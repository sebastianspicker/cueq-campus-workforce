# Testing cueq

Run checks from the repository root. Start with the command closest to your
change, then use the broader repository check before merging.

## Everyday checks

`make quick` is the normal feedback loop. It checks architecture rules, lint,
TypeScript, the tooling tests in `scripts/`, and each workspace's default test
suite. `make build` compiles all
shared packages and creates production builds for the API and web application.

For a complete local check, use `make check`. It expects the installed dependency
graph and a disposable PostgreSQL database. It runs repository hygiene,
architecture, lint, formatting, both TypeScript compilers, Knip, documentation
links, schemas, migration deployment, default tests, coverage thresholds, the
full API coverage report, and the OpenAPI drift check. It runs no database or
HTTP integration tests.

Useful focused commands include:

| Command                           | Use it for                                              |
| --------------------------------- | ------------------------------------------------------- |
| `make docs-check`                 | Repository-relative Markdown links                      |
| `make hygiene-check`              | Files that must not be tracked                          |
| `make knip`                       | Unused files, exports, dependencies, and binaries       |
| `make schemas`                    | Compiling the committed JSON Schemas                    |
| `make openapi-check`              | Comparing generated OpenAPI with the committed snapshot |
| `./scripts/pnpm.sh test:coverage` | Workspace coverage thresholds                           |

`make generate` refreshes Prisma and committed generated files; it is a write
operation, not a check. CI runs it and rejects an unexpected diff.

## Where tests live

- Shared contracts, policy, and domain tests are co-located under
  `packages/*/src`.
- API service, adapter, security, and controller tests are under
  `apps/api/src`.
- `apps/api/src/route-policy.test.ts` checks who may call each
  route. After an intended change, update `route-matrix.txt` with
  `vitest run -u` for that file and review the diff.
- `apps/api/src/openapi.test.ts` checks that the committed OpenAPI file describes
  the body, query and success answer of every route, or lists it as an exception.
- Seed guard and backup drill tests are under `packages/database`, and tooling
  tests are in `scripts/`. Both use `node:test` and need no database.
- The repository does not contain a browser end-to-end suite or a separate
  database or HTTP integration suite.

Contracts, policy, and domain packages leave files named
`*.integration.test.ts`, `*.acceptance.test.ts`, and `*.compliance.test.ts` out
of their default run. Include those co-located tests with:

```bash
CUEQ_INCLUDE_SPECIALIZED_TESTS=1 ./scripts/pnpm.sh test
```

This flag does not start services or add browser coverage. Each test still needs
the environment used by its implementation.

## Check documentation changes

For a documentation-only change, run:

```bash
./scripts/pnpm.sh exec prettier --check README.md docs/TESTING.md
make docs-check
git diff --check
```

Replace the example file names with the Markdown files you changed. Keeping the
list explicit avoids checking ignored or local notes outside the contribution.
The link checker validates local file targets in tracked and non-ignored
Markdown. It does not fetch external URLs or validate heading fragments.

## CI

GitHub Actions uses Node.js 22.13.0, pnpm 11.24.0, and PostgreSQL 16. It checks
generated artifacts, audits production dependencies, seeds the baseline, runs
`make check`, and builds the monorepo. A second job repeats setup and the full
check from a fresh clone.

This workflow runs for Dependabot pull requests to `main` and when started
manually. Other pull requests, pushes and tags do not start it. Dependency Review
runs only for Dependabot pull requests. CodeQL analyzes JavaScript and
TypeScript on pull requests and pushes to `main`, alpha tags and a weekly
schedule.

Pull requests limited to the README or Pages demo use the smaller Pages path, which
builds and verifies the static demo. Always inspect hosted results on the commit
you intend to merge or release.

## Tests that need another environment

PostgreSQL behavior needs a real database run, which no suite in the repository
performs. Visible layout, keyboard,
responsive, and accessibility behavior needs a browser connected to the web app
and API. OIDC, SAML, terminal, HR, payroll, webhook, and deployment behavior
needs the relevant external system. Report these checks as unrun when the needed
environment was unavailable.

The reproducible roster workload checks output parity; timing is measured
separately from CI assertions. Dashboard tests cover Berlin DST midnights and
keep count and list queries in one repeatable-read snapshot.
