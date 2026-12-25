# cueq

> **Archived proof of concept.** This repository is no longer maintained and is provided "as is", without warranty or support. This project shows that time tracking, leave, shift planning and approvals for German universities can be built on open-source software, instead of buying a commercial workforce-management suite. **Alternatives:** [Kimai](https://www.kimai.org/), [ATOSS](https://www.atoss.com/), [Interflex](https://interflex.com/). See [Alternatives](#alternatives).

cueq is a time and workforce management application for German universities,
built with Next.js, NestJS, and PostgreSQL.

> _Claude was used to polish and proof-read the code and documentation of this repository._

<details>
<summary>Status and limitations</summary>

**Project status: archived proof of concept.** This project shows that time tracking, leave,
shift planning and approvals for German universities can be built on open-source software,
instead of buying a commercial workforce-management suite. It is no longer maintained and is
provided "as is". Review and test it before reuse; you are responsible for adapting it to your
needs. Evaluate it with sample data only; authentication and employee-data handling were never
qualified.

**Disclaimer.** Calculations and policy examples are not employment or legal advice, payroll
approval or a compliance decision. Your organization must review working-time rules, access
controls, privacy requirements and integrations before considering real employee records.

</details>

Use sample data to try it locally. It is not suitable for real employee records.

Try the [interactive GitHub Pages demo](https://sebastianspicker.github.io/cueq-campus-workforce/).
No account or setup is required. All demo records are invented and changes stay
in the current browser tab; the demo does not connect to the API.

## What it covers

- Employees record time, request corrections, and manage leave.
- Team leads review requests and plan rosters and on-call coverage.
- HR staff manage employment records, monthly closing, reports, and exports.
- Administrators configure policies and integrations and review audit records.

The interface is available in German and English. Policies and sample records
use a German university setting. To use cueq elsewhere, review the working-time
rules, roles, retention requirements, and integrations for your organization.
The [feature guide](docs/product-specs/README.md) and
[university HR guide](docs/UNIVERSITY-HR.md) describe the workflows in more detail.

The public demo and the full application have different data paths:

```mermaid
flowchart LR
  Demo[Browser-only demo] --> Sample[Invented records in the current tab]
  Web[Full web application] --> API[NestJS API]
  API --> DB[PostgreSQL]
```

## Screenshot tour

The tour shows the browser-only demo, using invented people and records. It
previews three workflows in German. Reloading resets everything. To run the full
application, follow the setup below.

### 1. Record a working day

See the week as a timetable, with the accounts below it. Select `Gehen buchen`
to record a sample clock-out.

![Week as a timetable with worked hours per day, the time account, and leave left](docs/assets/screenshots/demo/01-today.png)

### 2. Review and correct bookings

Every booking is listed with its times and hours. Select `Korrigieren` to ask
for a sample correction; it then appears under `Meine Anträge`.

![List of bookings with a form for correcting one of them](docs/assets/screenshots/demo/02-bookings.png)

### 3. Decide a request

Select a request to see whom it waits for, its deadline, and what helps to
decide. `Genehmigen` approves it; `Ablehnen` needs a reason. The number in the
navigation follows.

![List of waiting requests beside an open leave request with its route and the decision](docs/assets/screenshots/demo/03-approvals.png)

The demo has a light and a dark theme and works on a phone. [Preview and maintain the demo locally](docs/demo/README.md).

## Run locally

Requirements: Node.js 22.13 or later, pnpm 11.24.0, Docker with Compose,
GNU Make, and OpenSSL.

Run from the repository root:

```bash
cp .env.example .env
openssl rand -base64 32
# Set the generated value as WEBHOOK_SECRET_ENCRYPTION_KEY in .env.
make setup
./scripts/pnpm.sh --filter @cueq/database db:seed:demo
make dev
```

Open <http://localhost:3000/de/settings> and choose a mock token from the
[development guide](docs/DEVELOPMENT.md). The API runs on port 3001, with API
documentation at <http://localhost:3001/api/docs> in development. Docker Compose
runs PostgreSQL at `127.0.0.1:5433`; the web client and API run on your machine.

## Common commands

Run these from the repository root:

| Command           | Purpose                                                         |
| ----------------- | --------------------------------------------------------------- |
| `make dev`        | Start the API and web development processes                     |
| `make quick`      | Run architecture checks, lint, type checking, and default tests |
| `make check`      | Run all repository checks, including migrations on PostgreSQL   |
| `make build`      | Build all applications and libraries                            |
| `make generate`   | Regenerate Prisma, OpenAPI, and schema-derived artifacts        |
| `make docs-check` | Check repository-relative Markdown links                        |
| `make help`       | List supported Make targets                                     |

`make check` needs a disposable PostgreSQL database. Browser flows and
connections to identity, terminal, HR, payroll, and webhook services need
separate checks. See [Testing](docs/TESTING.md) for the details.

## Repository layout

| Path                 | Contents                                                    |
| -------------------- | ----------------------------------------------------------- |
| `apps/web`           | Next.js interface with German and English translations      |
| `apps/api`           | NestJS API, authorization, transactions, and scheduled work |
| `packages/contracts` | Shared Zod HTTP and event contracts                         |
| `packages/policy`    | Versioned policy definitions                                |
| `packages/domain`    | Calculations and state machines                             |
| `packages/database`  | Prisma schema, migrations, seeds, and database tools        |
| `docs/demo`          | Browser-only GitHub Pages demo                              |

The web client and API run as separate processes. Shared packages are private
workspace libraries. See [Architecture](ARCHITECTURE.md) for the runtime,
user journeys, state machines, data model, and a code map.

## Documentation and contributions

The [documentation index](docs/README.md) links to setup, architecture,
configuration, feature, and operations guides.

Read [Contributing](CONTRIBUTING.md) before opening a pull request. For setup
questions, see [Support](SUPPORT.md). Report suspected vulnerabilities through
the private process in [SECURITY.md](SECURITY.md).

## Alternatives

These maintained projects cover similar ground.

| Project   | What it is                              | Type        | Link                                    |
| --------- | --------------------------------------- | ----------- | --------------------------------------- |
| Kimai     | Self-hosted time tracking               | open source | [kimai.org](https://www.kimai.org/)     |
| ATOSS     | Workforce management and time recording | commercial  | [atoss.com](https://www.atoss.com/)     |
| Interflex | Time and attendance systems             | commercial  | [interflex.com](https://interflex.com/) |

## License

cueq is available under the [MIT License](LICENSE).
