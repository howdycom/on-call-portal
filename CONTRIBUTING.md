# Contributing

Use the Node version of `.nvmrc`, and turn on the local checks once:

```bash
npm ci
git config core.hooksPath .githooks
```

`npm run demo` runs the portal without any account, which is the quickest way to see a change.

Before you open a pull request:

```bash
npm run typecheck
npm run lint
npm run test:gates
npm run test:coverage
npm run build
```

- Every line, branch and function in `src` has a test, and `npm run test:coverage` fails below 100%. Code that no case can reach is simplified, not skipped. [Testing and coverage](docs/testing.md) has the rules.
- When the portal asks GitHub, Google Cloud or Slack for something new, teach it to the made-up company in `demo/company.mjs` too.
- Nothing about a real company goes in the repository. If something changes from one company to another, it belongs in the configuration, with a test and a line in [Configuration](docs/configuration.md).
- Write the interface and the documents in plain words, for somebody who is on call for a product they do not know.
