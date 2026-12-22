import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(new URL("../package.json", import.meta.url));
const ts = require("typescript");
const baselinePath = "scripts/test-mock-baseline.tsv";
const testPath = /^(?:src|test|scripts)\/.*\.[cm]?[jt]sx?$/;
const testFile = /(?:^|\/)(?:tests?|test-db|e2e|post-deploy|fixtures)(?:\/|\.)|\.(?:test|spec)\.|(?:vitest|playwright)\.(?:setup|config)/;
const registration = new Set([
  "mock",
  "doMock",
  "spyOn",
  "stubGlobal",
  "module",
  "method",
  "getter",
  "setter",
  "route",
  "routeFromHAR",
  "intercept",
  "replaceProperty",
  "withImplementation",
  "mockImplementation",
  "mockImplementationOnce",
  "mockReturnValue",
  "mockReturnValueOnce",
  "mockResolvedValue",
  "mockResolvedValueOnce",
  "mockRejectedValue",
  "mockRejectedValueOnce",
]);
const configuringOps = new Set([
  "mockImplementation",
  "mockImplementationOnce",
  "mockReturnValue",
  "mockReturnValueOnce",
  "mockResolvedValue",
  "mockResolvedValueOnce",
  "mockRejectedValue",
  "mockRejectedValueOnce",
  "withImplementation",
]);
const sourceExtensions = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];
const aliasRoots = [["@", "src"]];

// Match complete HTTPS origins, never suffixes. Display names are not part of the allowlist.
const origins = new Set([
  "https://api.github.com",
  "https://www.googleapis.com",
  "https://oauth2.googleapis.com",
  "https://slack.com",
]);
const providerPackages = new Set();

function member(expression) {
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteral(expression.argumentExpression)) return expression.argumentExpression.text;
  return undefined;
}

function calledName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  return member(expression);
}

function literal(node) {
  if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) return node.text;
  return undefined;
}

function approvedRoute(node) {
  const value = literal(node);
  if (!value) return false;
  const match = /^(https:\/\/[^/*?#]+)\//.exec(value);
  return Boolean(match && origins.has(match[1]));
}

function isObservingSpy(call) {
  // Vitest/Jest spies call through by default. Configured spies keep the target
  // in the fingerprint so a different target is a different row.
  const receiver = call.expression.expression;
  return Boolean(receiver && ts.isIdentifier(receiver) && ["vi", "jest"].includes(receiver.text));
}

function isProviderModule(call, operation) {
  return ["mock", "doMock", "module"].includes(operation) && providerPackages.has(literal(call.arguments[0]));
}

function walkParents(node, visit) {
  for (let current = node.parent; current; current = current.parent) {
    const result = visit(current);
    if (result !== undefined) return result;
  }
  return undefined;
}

function isProviderFactory(node) {
  return (
    walkParents(node, (current) => {
      if (ts.isCallExpression(current) && isProviderModule(current, member(current.expression))) return true;
      return undefined;
    }) ?? false
  );
}

function normalized(node, source) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, node.getText(source));
  const tokens = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) tokens.push(scanner.getTokenText());
  return tokens.join(" ");
}

function functionName(node) {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) return node.parent.name.text;
  return undefined;
}

function assignedName(node, source) {
  return (
    walkParents(node, (current) => {
      if (ts.isVariableDeclaration(current) || ts.isPropertyAssignment(current)) return normalized(current.name, source);
      if (ts.isExpressionStatement(current) || ts.isFunctionLike(current)) return "<inline>";
      return undefined;
    }) ?? "<inline>"
  );
}

function enclosingNamedFunction(node) {
  return walkParents(node, (current) => (ts.isFunctionLike(current) ? functionName(current) : undefined));
}

function enclosesDefaultExport(node) {
  return walkParents(node, (current) => {
    if (!ts.isFunctionLike(current)) return undefined;
    if (current.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) return true;
    if (ts.isExportAssignment(current.parent) && current.parent.expression === current) return true;
    return undefined;
  }) === true;
}

function rootIdentifier(expression) {
  let current = expression;
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) current = current.expression;
  return ts.isIdentifier(current) ? current.text : undefined;
}

function globalish(expression, source) {
  return /^(?:globalThis|global|window|\w+\.prototype)$/.test(expression.getText(source));
}

function statementList(node) {
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) return node.statements;
  if (ts.isFunctionLike(node) && node.body && ts.isBlock(node.body)) return node.body.statements;
  return undefined;
}

function unwrapSpy(expression) {
  let current = expression;
  while (ts.isCallExpression(current) && (ts.isPropertyAccessExpression(current.expression) || ts.isElementAccessExpression(current.expression)) && configuringOps.has(member(current.expression) ?? "")) {
    current = current.expression.expression;
  }
  if (ts.isCallExpression(current) && member(current.expression) === "spyOn" && isObservingSpy(current)) return current;
  return undefined;
}

const setupHookNames = new Set(["beforeEach", "beforeAll", "before"]);

function isSetupHookCallback(node) {
  const parent = node.parent;
  if (!ts.isCallExpression(parent)) return false;
  const callee = parent.expression;
  return ts.isIdentifier(callee) && setupHookNames.has(callee.text);
}

function declaresName(fn, name) {
  if (fn.parameters.some((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === name)) return true;
  let declared = false;
  const visit = (node) => {
    if (ts.isFunctionLike(node)) return;
    if (!declared && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) declared = true;
    if (!declared) ts.forEachChild(node, visit);
  };
  visit(fn.body);
  return declared;
}

function precedingSpy(identifier) {
  const name = identifier.text;
  let current = identifier;
  while (current.parent) {
    const parent = current.parent;
    const statements = statementList(parent);
    if (statements) {
      let best;
      const scan = (node) => {
        if (node.pos > identifier.pos) return;
        if (ts.isClassLike(node)) return;
        if (ts.isFunctionLike(node) && (!isSetupHookCallback(node) || declaresName(node, name))) return;
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer) {
          const spy = unwrapSpy(node.initializer);
          if (spy) best = spy;
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left) && node.left.text === name) {
          const spy = unwrapSpy(node.right);
          if (spy) best = spy;
        }
        ts.forEachChild(node, scan);
      };
      for (const statement of statements) {
        if (statement.pos > identifier.pos) continue;
        scan(statement);
      }
      if (best) return best;
    }
    if (ts.isFunctionLike(parent) && parent.parameters.some((parameter) => ts.isIdentifier(parameter.name) && parameter.name.text === name)) return undefined;
    current = parent;
  }
  return undefined;
}

function spyLinked(spy, configuringCalls) {
  const parent = spy.parent;
  if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && configuringOps.has(member(parent) ?? "")) return true;
  return configuringCalls.some((call) => {
    const receiver = call.expression.expression;
    return ts.isIdentifier(receiver) && precedingSpy(receiver) === spy;
  });
}

function importedBindings(source) {
  const names = new Set();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause || statement.importClause.isTypeOnly) continue;
    const clause = statement.importClause;
    if (clause.name) names.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) if (!element.isTypeOnly && ts.isIdentifier(element.name)) names.add(element.name.text);
    } else if (bindings && ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
  }
  return names;
}

function reexportEdges(source) {
  const edges = [];
  let defaultExportName;
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) defaultExportName = statement.expression.text;
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue;
    const spec = statement.moduleSpecifier ? literal(statement.moduleSpecifier) : undefined;
    if (spec?.startsWith(".") || aliasPath(spec)) {
      if (!statement.exportClause) edges.push({ kind: "star", spec });
      else if (ts.isNamespaceExport(statement.exportClause)) edges.push({ kind: "namespace", spec, local: statement.exportClause.name.text });
      else if (ts.isNamedExports(statement.exportClause)) {
        edges.push({
          kind: "named",
          spec,
          names: statement.exportClause.elements.filter((element) => !element.isTypeOnly).map((element) => ({
            imported: element.propertyName?.text ?? element.name.text,
            local: element.name.text,
          })),
        });
      }
    } else if (!statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        if (!element.isTypeOnly && element.name.text === "default" && element.propertyName) edges.push({ kind: "local-default", local: element.propertyName.text });
      }
    }
  }
  return { edges, defaultExportName };
}

function parse(file, content) {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const registrations = [];
  const helperOccurrences = [];
  const helpers = new Set();
  const operationAliases = new Map();
  const directSpies = [];
  const configuringCalls = [];
  const imported = importedBindings(source);
  const { edges: reexports, defaultExportName } = reexportEdges(source);
  // Production modules reached from tests still contribute vi/jest registrations.
  // Assignment replacements are a test-file boundary, so data writes are not rows.
  const recordAssignments = testFile.test(file);
  let defaultHelper = false;

  function callLabel(node, operation) {
    if (operation === "fn") return assignedName(node, source);
    if (["spyOn", "method", "getter", "setter", "replaceProperty", "defineProperty"].includes(operation)) {
      return node.arguments
        .slice(0, 2)
        .map((argument) => normalized(argument, source))
        .join(".");
    }
    if (operation?.startsWith("mock") && operation !== "mock" && node.expression.expression) {
      const receiver = node.expression.expression;
      const spy = ts.isIdentifier(receiver) ? precedingSpy(receiver) : undefined;
      const target = spy ? " " + spy.arguments.slice(0, 2).map((argument) => normalized(argument, source)).join(".") : "";
      return normalized(receiver, source) + target;
    }
    const target = node.arguments[0];
    return target ? normalized(target, source) : normalized(node.expression, source);
  }

  function record(node, label) {
    registrations.push({ node, label });
    const helper = enclosingNamedFunction(node);
    if (helper) helpers.add(helper);
    if (enclosesDefaultExport(node)) defaultHelper = true;
  }

  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isObjectBindingPattern(node.name) && ["vi", "jest", "mock"].includes(node.initializer.getText(source))) {
        for (const element of node.name.elements) {
          if (ts.isIdentifier(element.name)) operationAliases.set(element.name.text, element.propertyName?.getText(source) ?? element.name.text);
        }
      } else if (ts.isIdentifier(node.name)) {
        const aliased = member(node.initializer);
        if (registration.has(aliased)) operationAliases.set(node.name.text, aliased);
      }
    }
    if (ts.isCallExpression(node)) {
      const operation = member(node.expression) ?? (ts.isIdentifier(node.expression) ? operationAliases.get(node.expression.text) : undefined);
      const target = node.arguments[0];
      const receiverNode = ts.isPropertyAccessExpression(node.expression) || ts.isElementAccessExpression(node.expression) ? node.expression.expression : undefined;
      const receiver = receiverNode?.getText(source);
      const called = calledName(node.expression);
      const mockFunction = operation === "fn" && receiver && /^(?:vi|jest|(?:\w+\.)?mock)$/.test(receiver) && node.arguments.length > 0 && !isProviderFactory(node);
      const nodeMockOperation = ["module", "method", "getter", "setter"].includes(operation);
      const mockRegistration = registration.has(operation) && (!nodeMockOperation || !receiver || /(?:^|\.)mock$/.test(receiver));
      const testOverride = Boolean(called && /^(?:set|reset)\w+ForTests$/.test(called) && target && !["null", "undefined"].includes(target.getText(source)));
      const root = target ? rootIdentifier(target) : undefined;
      const mutatingCall = Boolean(
        recordAssignments &&
          target &&
          ((receiver === "Object" && (operation === "defineProperty" || operation === "assign")) || (receiver === "Reflect" && operation === "set")) &&
          (globalish(target, source) || (root && imported.has(root))),
      );
      const directSpy = operation === "spyOn" && isObservingSpy(node);
      if (directSpy) directSpies.push(node);
      if (configuringOps.has(operation)) configuringCalls.push(node);
      if ((mockRegistration || mockFunction || testOverride || mutatingCall) && !directSpy && !isProviderModule(node, operation) && !(operation === "route" && approvedRoute(target))) {
        record(node, (operation ?? called) + " " + callLabel(node, operation));
      } else if (!directSpy && (ts.isIdentifier(node.expression) || operation)) {
        helperOccurrences.push({ node, name: operation ?? node.expression.text });
      }
    }
    if (recordAssignments && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = node.left.getText(source);
      const root = rootIdentifier(node.left);
      if (/^(?:globalThis|global|window)\s*[.[]|^[\s\S]*\.prototype\s*[.[]/.test(left) || (root && imported.has(root))) {
        record(node, "assignment " + normalized(node.left, source));
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const spy of directSpies) {
    if (!spyLinked(spy, configuringCalls)) continue;
    record(spy, "spyOn " + spy.arguments.slice(0, 2).map((argument) => normalized(argument, source)).join("."));
  }
  if (defaultExportName && helpers.has(defaultExportName)) defaultHelper = true;
  return { file, source, registrations, helpers, helperOccurrences, defaultHelper, reexports, defaultExportName };
}

function aliasPath(moduleName) {
  if (!moduleName) return undefined;
  for (const [pattern, root] of aliasRoots) {
    if (moduleName !== pattern && !moduleName.startsWith(pattern + "/")) continue;
    const rest = moduleName.slice(pattern.length).replace(/^\//, "");
    return posix.normalize(rest ? posix.join(root, rest) : root);
  }
  return undefined;
}

function resolveExisting(file, moduleName, available) {
  const path = moduleName?.startsWith(".") ? posix.normalize(posix.join(posix.dirname(file), moduleName)) : aliasPath(moduleName);
  if (!path) return undefined;
  if (available.has(path)) return path;
  const stem = path.replace(/\.[cm]?[jt]sx?$/, "");
  const candidates = [
    ...sourceExtensions.map((extension) => stem + extension),
    stem + "/index.ts",
    stem + "/index.tsx",
    stem + "/index.js",
    stem + "/index.mjs",
  ];
  return candidates.find((candidate) => available.has(candidate));
}

function resolveTestImport(file, moduleName, table) {
  const resolved = resolveExisting(file, moduleName, table);
  return resolved ? table.get(resolved) : undefined;
}

function namespaceExports(entry, table) {
  const pairs = [];
  for (const edge of entry.reexports) {
    if (edge.kind !== "namespace") continue;
    const remote = resolveTestImport(entry.file, edge.spec, table);
    if (remote) pairs.push([edge.local, remote]);
  }
  return pairs;
}

function addExpanded(imports, prefix, entry) {
  for (const name of entry.helpers) imports.set(prefix + "." + name, entry);
  if (entry.defaultHelper) imports.set(prefix + ".default", entry);
}

function importedHelpers(entry, table) {
  const imports = new Map();
  for (const statement of entry.source.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
    const remote = resolveTestImport(entry.file, literal(statement.moduleSpecifier), table);
    if (!remote?.source) continue;
    const clause = statement.importClause;
    if (!clause) continue;
    if (clause.name && remote.defaultHelper) imports.set(clause.name.text, remote);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const alias of bindings.elements) {
        if (alias.isTypeOnly) continue;
        const importedName = alias.propertyName?.text ?? alias.name.text;
        if (importedName === "default" ? remote.defaultHelper : remote.helpers.has(importedName)) imports.set(alias.name.text, remote);
        for (const [local, nested] of namespaceExports(remote, table)) {
          if (local === importedName) addExpanded(imports, alias.name.text, nested);
        }
      }
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      addExpanded(imports, bindings.name.text, remote);
      for (const [local, nested] of namespaceExports(remote, table)) addExpanded(imports, bindings.name.text + "." + local, nested);
    }
  }
  return imports;
}

function helperCalls(entry, table) {
  const imported = importedHelpers(entry, table);
  return entry.helperOccurrences.filter(({ node, name }) =>
    ts.isIdentifier(node.expression) ? entry.helpers.has(name) || imported.has(name) : imported.has(node.expression.getText(entry.source)),
  );
}

function linkReexports(entry, table) {
  let changed = false;
  for (const edge of entry.reexports) {
    if (edge.kind === "local-default") {
      if (entry.helpers.has(edge.local) && !entry.defaultHelper) {
        entry.defaultHelper = true;
        changed = true;
      }
      continue;
    }
    const remote = resolveTestImport(entry.file, edge.spec, table);
    if (!remote) continue;
    if (edge.kind === "star") {
      for (const name of remote.helpers) {
        if (!entry.helpers.has(name)) {
          entry.helpers.add(name);
          changed = true;
        }
      }
    } else if (edge.kind === "named") {
      for (const { imported, local } of edge.names) {
        const present = imported === "default" ? remote.defaultHelper : remote.helpers.has(imported);
        if (!present) continue;
        if (local === "default") {
          if (!entry.defaultHelper) {
            entry.defaultHelper = true;
            changed = true;
          }
        } else if (!entry.helpers.has(local)) {
          entry.helpers.add(local);
          changed = true;
        }
      }
    }
  }
  if (entry.defaultExportName && entry.helpers.has(entry.defaultExportName) && !entry.defaultHelper) {
    entry.defaultHelper = true;
    changed = true;
  }
  return changed;
}

function fingerprint(node, source) {
  let text = normalized(node, source);
  if (ts.isCallExpression(node) && configuringOps.has(member(node.expression) ?? "")) {
    const receiver = node.expression.expression;
    const spy = receiver && ts.isIdentifier(receiver) ? precedingSpy(receiver) : undefined;
    if (spy) text += "\n" + normalized(spy, source);
  }
  return createHash("sha256").update(text).digest("hex").slice(0, 20);
}

export function scan(files) {
  const table = new Map([...files].map(([file, contents]) => [file, parse(file, contents)]));
  // Propagate registrations through local helper modules, including re-exports.
  let changed;
  do {
    changed = false;
    for (const entry of table.values()) {
      for (const { node } of helperCalls(entry, table)) {
        const name = enclosingNamedFunction(node);
        if (name && !entry.helpers.has(name)) {
          entry.helpers.add(name);
          changed = true;
        }
        if (!entry.defaultHelper && enclosesDefaultExport(node)) {
          entry.defaultHelper = true;
          changed = true;
        }
      }
      if (linkReexports(entry, table)) changed = true;
    }
  } while (changed);

  const findings = [];
  for (const entry of table.values()) {
    const { file, source, registrations } = entry;
    for (const { node, name } of helperCalls(entry, table)) registrations.push({ node, label: "mock helper " + name });
    for (const { node, label } of registrations) {
      const target = label.replace(/[\t\r\n]/g, " ").slice(0, 200);
      findings.push([file, target, fingerprint(node, source)].join("\t"));
    }
  }
  return findings.sort();
}

function relativeSpecifiers(file, content) {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const specs = [];
  const add = (node) => {
    const value = literal(node);
    if (value?.startsWith(".") || aliasPath(value)) specs.push(value);
  };
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && !node.isTypeOnly) add(node.moduleSpecifier);
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const dynamic = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require");
      if (dynamic) add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specs;
}

// Test files pull in local helpers, including modules that are not themselves tests.
export function reachableFromTests(available, read) {
  const present = new Set(available);
  const included = new Set();
  const contents = new Map();
  const queue = [...present].filter((file) => testFile.test(file));
  while (queue.length > 0) {
    const file = queue.pop();
    if (!file || included.has(file)) continue;
    included.add(file);
    const content = read(file);
    contents.set(file, content);
    for (const spec of relativeSpecifiers(file, content)) {
      const resolved = resolveExisting(file, spec, present);
      if (resolved && !included.has(resolved)) queue.push(resolved);
    }
  }
  return [...included].sort().map((file) => [file, contents.get(file)]);
}

function git(directory, args) {
  return execFileSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function listPaths(directory, base) {
  const raw = base ? git(directory, ["ls-tree", "-r", "--name-only", "-z", base]) : git(directory, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  return [...new Set(raw.split("\0").filter((file) => testPath.test(file)))];
}

function filesAt(directory, base) {
  return reachableFromTests(listPaths(directory, base), (file) => (base ? git(directory, ["show", `${base}:${file}`]) : readFileSync(join(directory, file), "utf8")));
}

function addedRows(actual, base) {
  const counts = new Map();
  for (const row of base) counts.set(row, (counts.get(row) ?? 0) + 1);
  return actual.filter((row) => {
    const count = counts.get(row) ?? 0;
    if (count === 0) return true;
    counts.set(row, count - 1);
    return false;
  });
}

function withoutFile(rows) {
  return rows.map((row) => row.slice(row.indexOf("\t") + 1));
}

export function compare(actual, committed, trusted) {
  // Growth ignores the file path so a rename is not a new registration.
  return {
    untracked: addedRows(actual, committed),
    stale: addedRows(committed, actual),
    growth: addedRows(withoutFile(committed), withoutFile(trusted)),
  };
}

function loadRows(contents) {
  return contents.split("\n").filter(Boolean);
}

function commitSha(directory, value) {
  try {
    return git(directory, ["rev-parse", "--verify", `${value}^{commit}`]).trim();
  } catch {
    return undefined;
  }
}

export function main(args, directory = process.cwd()) {
  const actual = scan(filesAt(directory));
  if (args.length === 1 && args[0] === "--write-baseline") {
    writeFileSync(join(directory, baselinePath), actual.join("\n") + "\n");
    return;
  }
  const base = args.length === 2 && args[0] === "--base" ? commitSha(directory, args[1]) : undefined;
  if (!base) throw new Error("Usage: check-test-mocks.mjs --base <trusted SHA>");
  const committed = loadRows(readFileSync(join(directory, baselinePath), "utf8"));
  const listed = git(directory, ["ls-tree", "--name-only", base, "--", baselinePath]).trim();
  const trusted = listed === baselinePath ? loadRows(git(directory, ["show", `${base}:${baselinePath}`])) : scan(filesAt(directory, base));
  const result = compare(actual, committed, trusted);
  for (const [kind, rows] of Object.entries(result)) {
    for (const row of rows) console.error(kind + ": " + row);
  }
  if (Object.values(result).some((rows) => rows.length > 0)) process.exitCode = 1;
  else console.log("Test mock boundaries verified against " + base);
}

export function isDirectRun(argvPath = process.argv[1]) {
  if (!argvPath?.endsWith("check-test-mocks.mjs")) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(argvPath)).href;
  } catch {
    return false;
  }
}

export function runCli(args = process.argv.slice(2), directory = process.cwd(), direct = isDirectRun()) {
  if (direct) main(args, directory);
}

runCli();
