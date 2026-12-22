# On-call Portal agent guidance

- Work on a named branch. Install the repository Git hooks with `git config core.hooksPath .githooks` and use the Node version in `.nvmrc`.
- Add or update tests with every code change. Cover each security failure path, including missing, invalid, and unauthorized input where applicable.
- Run real first-party routes, services, authorization, persistence, auditing, and job handlers wherever the scenario exercises them. Replace behavior only at the outbound boundary of a named external service. Use synthetic fixtures, isolated infrastructure, and call-through spies.
- Treat the test-double baseline as shrink-only. Remove a baseline entry when its legacy test double goes away. Run the policy check against the target branch and follow [Testing and coverage](docs/testing.md).
- Require 100% statements, branches, functions, and lines over the complete first-party application source inventory. Keep every threshold at 100% and preserve the inventory. Require a one-line explanation for any coverage-ignore or lint-disable directive. Never add an exclusion or directive to make a failing gate pass.
- Run `npm run lint`, `npm run typecheck`, `npm run test:coverage`, and `npm run build` before handing off application changes.
