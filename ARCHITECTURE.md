# Architecture

cueq is a TypeScript modular monolith for time recording, absence management,
shift planning, and related university HR work. The repository contains two
runtime applications, a Next.js web client and a NestJS API, plus shared
packages for contracts, policy, domain rules, and PostgreSQL access.

The API is the security and transaction boundary. The web client may hide or
show navigation based on the signed-in role, but every operation is authorized
again by the API.

## System overview

```mermaid
flowchart LR
  user[Employee or operator] --> web[Next.js web client]
  web -->|Bearer HTTP requests| api[NestJS API]
  terminal[Terminal or HR client] -->|Integration token| api
  identity[OIDC issuer or SAML bridge] -->|Signed identity token| api
  api -->|SQL via Prisma| db[(PostgreSQL)]
  api -->|Optional import| hr[HR master-data service]
  api -->|Signed webhook| receiver[Webhook receiver]
  payroll[Payroll consumer] -->|Export download| api
```

Identity providers, physical terminals, HR systems, payroll consumers, webhook
receivers, TLS termination, and network controls are supplied by the deployment
environment. The static GitHub Pages demo under `docs/demo` uses deterministic
browser data and does not connect to the application.

## How it runs

This diagram shows which processes run during local development and how they
connect.

```mermaid
flowchart LR
  browser[Browser]
  subgraph webproc [Next.js process, port 3000]
    mw[middleware.ts]
    pages["Locale routes /de, /en"]
  end
  subgraph apiproc [NestJS process, port 3001]
    guards[AuthGuard and RolesGuard]
    features[Feature modules]
    jobs[Scheduled jobs]
  end
  db[(PostgreSQL)]
  browser -->|"GET /de/..."| mw
  mw -->|locale and CSP| pages
  browser -->|"/api/v1/... with Bearer"| guards
  guards --> features
  features -->|Prisma transactions| db
  jobs -.->|"hourly or every 30 s"| db
  classDef focus fill:#fde68a,stroke:#b45309,color:#1f2937
  class features focus
```

`make dev` starts both processes on the host. Docker Compose starts only
PostgreSQL, published at `127.0.0.1:5433`. The browser always sends API calls
to the same origin under `/api`. `next.config.ts` rewrites `/api/:path*` to
`CUEQ_API_ORIGIN` (by default `http://localhost:3001`), so the API sees
`/v1/...` paths. The bearer
token is held in React state by `ApiProvider` and is not persisted; only the
API base URL is kept in `sessionStorage`. Users choose a token on the settings
page. In development these are mock identities; OIDC or a SAML bridge supply
real ones.

Background work runs inside the API process through `@nestjs/schedule`. There
is no separate worker or queue:

| Job                         | Schedule      | Effect                                                                     |
| --------------------------- | ------------- | -------------------------------------------------------------------------- |
| `WorkflowEscalationService` | hourly        | Escalates overdue `PENDING` or `ESCALATED` workflows                       |
| `ClosingCutoffService`      | hourly        | Moves `OPEN` closing periods past cut-off to `REVIEW`                      |
| `WebhookJobWorkerService`   | startup, 30 s | Works through webhook dispatch jobs; starts them itself only if configured |
| `DocumentRecoveryService`   | 30 s          | Resolves staged document uploads after interruptions                       |
| `DocumentRemindersService`  | hourly        | Creates in-app reminders for expiring documents                            |
| `LifecycleRemindersService` | startup, 30 s | Creates in-app reminders for due lifecycle tasks                           |
| `LifecycleAutomationWorker` | startup, 30 s | Runs lifecycle automation rules                                            |

Where in the code:

- [apps/api/src/main.ts](apps/api/src/main.ts): API bootstrap, shutdown, Swagger
  in development.
- [apps/api/src/platform/http/configure-http-boundary.ts](apps/api/src/platform/http/configure-http-boundary.ts):
  Helmet, CORS, body limits, and exception filters, in that order.
- [apps/api/src/app.module.ts](apps/api/src/app.module.ts): module composition
  and `ScheduleModule`.
- [apps/api/src/platform/auth/guards/auth.guard.ts](apps/api/src/platform/auth/guards/auth.guard.ts):
  bearer verification and person resolution.
- [apps/web/next.config.ts](apps/web/next.config.ts): `/api` rewrite and
  security headers.
- [apps/web/src/middleware.ts](apps/web/src/middleware.ts): locale routing and
  the per-request content security policy.
- [apps/web/src/platform/http/api-context.tsx](apps/web/src/platform/http/api-context.tsx):
  token and API base URL state.
- [docker-compose.yml](docker-compose.yml): local PostgreSQL.

## Repository layers

The runtime code is split by responsibility:

- `apps/web` contains locale-aware routes, browser preferences, shared UI, and
  the HTTP client.
- `apps/api` contains authentication, authorization, transactions, scheduled
  work, and the application features.
- `packages/contracts` defines Zod request, response, and event schemas shared
  by the applications.
- `packages/policy` contains versioned workforce policies.
- `packages/domain` contains pure calculations and state machines for time,
  absence, rosters, workflows, closing, and audit behavior.
- `packages/database` owns the Prisma schema, migrations, client, seed data,
  imports, document storage, and recovery tools.
- `schemas/domain` contains the JSON Schemas of the calculation inputs and
  outputs, from which TypeScript bindings are generated, and the schema of the
  backup report. The API itself is described by `contracts/openapi/openapi.json`.

The shared packages are private workspace dependencies. PostgreSQL is required
to run the API; the repository's Compose file starts only a local PostgreSQL
instance.

Dependencies point inward:

```mermaid
flowchart BT
  policy[packages/policy] --> zod[Zod]
  contracts[packages/contracts] --> zod
  domain[packages/domain] --> policy
  database[packages/database] --> prisma[Prisma and PostgreSQL]
  web[apps/web] --> contracts
  api[apps/api] --> contracts
  api --> domain
  api --> policy
  api --> database
```

`packages/domain` must not depend on NestJS, Prisma, HTTP, browser, filesystem,
or process APIs. Contracts and policy depend on Zod but no other workspace
package. The database package handles persistence rather than domain or HTTP
orchestration. `scripts/check-architecture.mjs` checks these rules, package and
feature cycles, retired paths, public feature imports, and selected ownership
boundaries.

## API modules

`apps/api/src/app.module.ts` is the composition root. Authentication, HTTP
policy, validation, and transactions live under `apps/api/src/platform`;
Prisma lifecycle code lives under `apps/api/src/persistence`.

Application features live under `apps/api/src/modules`:

```text
absence       attendance    audit          closing       documents
integrations  lifecycle     people         policy        projects
reporting     scheduling    session        workflows
```

A feature owns its controllers, application services, and internal helpers.
Another feature imports from its `public.ts` file instead of reaching into its
internals. Writes to an aggregate owned by another feature go through a narrow
application port implemented by that owner.

The workflows feature decides and coordinates effects on absences, bookings,
and rosters through those ports. Absence and closing use the smaller
`modules/workflows/workflow-runtime.public.ts` API for assignments and state
queries. This keeps the NestJS module graph acyclic without `forwardRef`.
Reporting and integrations expose data or protocols but do not take ownership
of the underlying business records.

## User journeys

### Record a booking

This diagram shows what happens when an employee clocks in on the week page.
Clocking out sends `POST /v1/bookings/{id}/end` and takes the same steps, except
that the server's clock sets the end and an update replaces the insert.

People start their own bookings only for now (15 minutes either way). A time
they forgot is a request, `POST /v1/workflows/missing-bookings`: a workflow of
type `BOOKING_CORRECTION` on the appointment instead of a booking. Approving it
writes the booking through the same writer, with source `MANUAL`. HR may still
record bookings for others directly.

```mermaid
sequenceDiagram
  autonumber
  actor U as Employee
  participant ui as Week page
  participant guard as AuthGuard
  participant svc as BookingDomainService
  participant db as PostgreSQL
  U->>ui: Select clock-in
  ui->>guard: POST /api/v1/bookings
  guard->>db: Resolve token to Person
  guard->>svc: createBooking(user, payload)
  svc->>db: Check closing period lock
  svc->>db: BEGIN, advisory lock on person
  svc->>db: Overlap check, INSERT Booking
  svc->>db: INSERT AuditEntry and outbox event, COMMIT
  svc-->>ui: Booking JSON
  ui-->>U: Updated week
```

The guard (3) verifies the token with the configured identity provider and maps
its subject to a local `Person`; a different e-mail address is only recorded. `ZodValidationPipe` checks the body against
`CreateBookingSchema` before the service runs. The service then checks that
the user may act for the target person. Steps 6–8 run in one Prisma
transaction: the closing lock is checked again, a transaction-scoped advisory
lock serializes writes for that person, and the `booking.created` outbox row is
committed together with the booking and its audit entry. If the month is
locked for closing, the request fails with 409 `CLOSING_PERIOD_LOCKED` and an
audit entry records the blocked attempt.

A booking without an end counts as running for 16 hours. After that it was
forgotten: it no longer grows, no longer blocks new bookings, and its end has to
be added through a correction request.

Where in the code:

- [apps/web/src/app/[locale]/dashboard/use-week.ts](apps/web/src/app/[locale]/dashboard/use-week.ts)
- [apps/api/src/modules/attendance/bookings.controller.ts](apps/api/src/modules/attendance/bookings.controller.ts)
- [apps/api/src/modules/attendance/booking-domain.service.ts](apps/api/src/modules/attendance/booking-domain.service.ts)
- [apps/api/src/modules/attendance/booking-create.writer.ts](apps/api/src/modules/attendance/booking-create.writer.ts)
  and [booking-end.writer.ts](apps/api/src/modules/attendance/booking-end.writer.ts)
- [apps/api/src/platform/transactions/closing-lock.helper.ts](apps/api/src/platform/transactions/closing-lock.helper.ts)
  and [transaction-lock.helper.ts](apps/api/src/platform/transactions/transaction-lock.helper.ts)

### Request and approve leave

This diagram shows how a leave request reaches an approver and how the
approval changes the absence. The workflows feature never writes the absence
itself.

```mermaid
sequenceDiagram
  autonumber
  actor E as Employee
  actor L as Team lead
  participant abs as AbsenceDomainService
  participant wf as WorkflowsDomainService
  participant fx as WorkflowAbsenceEffects
  participant db as PostgreSQL
  E->>abs: POST /v1/absences
  abs->>wf: buildWorkflowAssignment (route approver)
  abs->>db: INSERT Absence REQUESTED, WorkflowInstance PENDING
  abs-->>E: Absence JSON
  L->>wf: GET /v1/workflows/inbox
  L->>wf: POST /v1/workflows/:id/decision APPROVE
  wf->>db: BEGIN, check actor and closing lock
  wf->>db: transitionWorkflow, UPDATE WorkflowInstance
  wf->>fx: applyWorkflowEffect (port)
  fx->>db: UPDATE Absence APPROVED, audit, COMMIT
  wf-->>L: Updated workflow
```

Absence types that need approval get a `LEAVE_REQUEST` workflow in the same
transaction as the absence (3). The approver comes from the requester's
supervisor, delegation rules, and the workflow policy (2). The decision (6–10)
is one transaction. The actor is authorized before closing guards run, so a
non-approver gets 403 rather than 409. The state change uses the pure
`transitionWorkflow` from `packages/domain` (8). The effect on the absence (9)
goes through `ABSENCE_WORKFLOW_EFFECTS_PORT`, which the absence feature
implements. Booking corrections, shift swaps, and overtime approvals use the
same decision path with the attendance and scheduling ports. The absence note
stays private; the approver reads only `approverReason`. Parental leave is
routed to HR.

The person a request is about (`subjectPersonId`, and for a shift swap also the
one who is to take over) is never routed to, delegated to, or allowed to decide,
whoever filed the request. HR and administrators may take over a request that is
escalated, has no approver, or is held by HR; whoever decides becomes its
approver. Other requests stay with their approver until they escalate, and the
approver an escalation took them from may still decide. The supervisor named in
the appointment decides leave, corrections, and overtime without an approver role.
`application/authorization/request-standing.ts` holds these two rules. A late decision gets 409:
`WORKFLOW_ALREADY_DECIDED`, or `WORKFLOW_HANDED_OVER` for somebody who handed the
request on. Requester, subject, approver, former approvers, HR, and administrators
may read a request; those who handed it on do not see its reasons.

A substitute rule ("delegation rule") hands new and escalated requests of one
approver to another for its period. The chain is followed to the person without
a substitute of their own, up to the policy's delegation depth; an HR decision is
passed on only within HR. Leads and planners keep their own rules, HR and
administrators everyone's. Absences are not consulted: without a rule a request
waits with its approver until it escalates.

The escalation deadline counts hours of working days (no weekends, no holidays of
the appointment's calendar, Europe/Berlin), so 48 hours are two working days. The
first manual delegation of a request starts a new deadline; only manual
delegations count against the delegation depth. Requests that were filed for HR
alone (parental leave, changes to a locked month) escalate only to HR and
administrators.

Workflows write codes into the inbox in the same transaction: the approver learns
that a request waits, the requester and the person it is about learn the
decision. A sickness that an employee records is announced to HR and to the
supervisor of every appointment that got an entry, without note or diagnosis.
Former staff no longer see notices about other people's absences or requests.

The inbox takes a `scope`: `ASSIGNED` (waiting for me) and `HR` (escalated,
unassigned, or held by HR) list open requests by due date; `MINE`, `ALL`, and no
scope list history newest first. Items carry names, typed `facts` per request
type, and the stations of the request (`history`, read from the audit log)
instead of the stored payload.

A request about a locked month can be rejected or withdrawn but not approved. A
booking correction filed for a locked month goes to HR.

Overtime is filed against an appointment and a period of at most one month. On
approval the hours go into the time account that holds the end of the period, or
are added when HR prepares that account. Requests may not overlap an open one; a
period with approved hours takes more only as a supplement filed by HR.

`packages/domain/src/absence/rules.ts` holds who an absence applies to and what
work on such a day means; the terminal import, booking creation, time accounts
and roster checks share it. Absences read planned shifts through
`application/roster`, and tell the unit's planners through the inbox port.

Cancelling, ending early, and cutting a range out of an absence are one
operation: days are removed, the remaining parts keep their status and
approval, and the closing lock is checked for the removed days only. HR changes
other people's absences directly; an owner reduces a pending request directly
and asks the approver to take back approved days that have not begun, with a
`LEAVE_REQUEST` whose payload has `cancellation: true`. A sickness entry removes
its days from annual leave, comp time, and flex days.

Where in the code:

- [apps/web/src/app/[locale]/leave/page.tsx](apps/web/src/app/[locale]/leave/page.tsx)
  and [approvals/use-requests.ts](apps/web/src/app/[locale]/approvals/use-requests.ts)
- [apps/api/src/modules/absence/absence-create.writer.ts](apps/api/src/modules/absence/absence-create.writer.ts)
- [apps/api/src/modules/workflows/workflow-domain-decision.ts](apps/api/src/modules/workflows/workflow-domain-decision.ts)
- [apps/api/src/modules/workflows/workflow-side-effects.helper.ts](apps/api/src/modules/workflows/workflow-side-effects.helper.ts)
- [apps/api/src/application/ports/workflow-side-effects.port.ts](apps/api/src/application/ports/workflow-side-effects.port.ts)
- [apps/api/src/modules/absence/workflow-absence-effects.service.ts](apps/api/src/modules/absence/workflow-absence-effects.service.ts)

### Other flows

Some flows add more coordination:

- attendance, absence, and scheduling writes may also create workflow, audit,
  or outbox records in the same feature-owned transaction;
- workflow decisions call feature-owned ports to apply their effects;
- workflow escalation and closing cut-off scans run hourly in the API process;
- an administrator, or a configured schedule, starts a finite webhook dispatch,
  while startup recovery and 30-second polling resume existing jobs;
- the terminal gateway sends heartbeats and batches with a separate integration
  token, and HR users and administrators can upload batches too; batches apply
  locking, ordering, and idempotency checks;
- HR data can arrive as CSV through the token-protected API or from a configured
  HTTP provider; changes to appointments go through the people feature, one
  savepoint per person, so that a refused person does not stop the run;
- closing creates payroll export artifacts that authorized clients download
  through the API.

## Approval and closing states

Workflows and closing periods are the two state machines that most other
features check before they write. Both are pure functions in `packages/domain`;
the API persists the result.

This diagram shows the states a request such as leave, a booking correction, a
shift swap, or overtime goes through:

```mermaid
stateDiagram-v2
  [*] --> PENDING: submit with routed approver
  DRAFT --> SUBMITTED: SUBMIT
  SUBMITTED --> PENDING: SUBMIT
  PENDING --> ESCALATED: ESCALATE or hourly job
  ESCALATED --> ESCALATED: ESCALATE
  PENDING --> APPROVED: APPROVE
  ESCALATED --> APPROVED: APPROVE
  PENDING --> REJECTED: REJECT
  ESCALATED --> REJECTED: REJECT
  PENDING --> CANCELLED: CANCEL
  ESCALATED --> CANCELLED: CANCEL
  APPROVED --> [*]
  REJECTED --> [*]
  CANCELLED --> [*]
```

The API creates workflows directly in `PENDING` after routing the approver.
`DRAFT` and `SUBMITTED` exist in the state machine, and `CANCEL` is also allowed
from them; the API offers no `SUBMIT` action. `DELEGATE` changes the approver without
changing the state.
`APPROVED`, `REJECTED`, and `CANCELLED` are final.

This diagram shows the states of a monthly closing period, for one
organization unit or for all units:

```mermaid
stateDiagram-v2
  [*] --> OPEN
  OPEN --> REVIEW: start review or hourly cut-off
  REVIEW --> APPROVED: approve, checklist green
  APPROVED --> EXPORTED: export payroll file
  REVIEW --> OPEN: HR reopen, never exported
  APPROVED --> OPEN: HR reopen, never exported
  EXPORTED --> REVIEW: post-close correction approved
```

The hourly cut-off job starts the review. One period at a time is locked and
moved; a busy or failing period does not stop the others, and the audit entry
names the job, not a person. HR reopening a period, or creating one after its
cut-off, records `reopenedAt`: the job skips it until HR starts the review by
hand. In an emergency an administrator can start any review by hand.

A unit period needs the sign-off of the team lead during review, given by the
lead, by a deputy named in a delegation rule of a current lead of the unit, or
by HR with a reason. HR or an administrator approves once no checklist item is
in error, and never the person who signed the lead's part.

A period that has been exported cannot be reopened. To change it, HR requests a
post-close correction; the month stays exported until a second person approves
the request, which moves it to review and clears both signatures. In review HR
books missing time, changes or cancels another person's booking, or records or
shortens another person's absence, which also recalculates the affected time
accounts. Nobody approves a request that changes their own records. Every applied
correction, and every further request approved in the round, takes back the
lead's sign-off. An approved request counts for that round only. Bookings, absences, and workflow
decisions that overlap a locked period are rejected. A period without approval,
export or correction that was created by mistake can be withdrawn.

The database stores `APPROVED` as `ClosingStatus.CLOSED`, and
`closing-mapping.ts` converts between the two. An export creates an `ExportRun`
with a checksum, which payroll consumers download through the API. An exported
period answers with its stored run, also writes the same numbers in another
format, and refuses other numbers. The export takes its rows from the accounts
that match the plan in
[attendance](apps/api/src/modules/attendance/time-account.service.ts); months
from 2027 are cut at Berlin midnight
([month-boundaries.ts](apps/api/src/application/time/month-boundaries.ts)).

Where in the code:

- [packages/domain/src/workflow/index.ts](packages/domain/src/workflow/index.ts):
  `transitionWorkflow`.
- [packages/domain/src/closing/transitions.ts](packages/domain/src/closing/transitions.ts):
  closing transitions and role checks.
- [apps/api/src/modules/closing/closing.controller.ts](apps/api/src/modules/closing/closing.controller.ts)
  and [closing-mapping.ts](apps/api/src/modules/closing/closing-mapping.ts).
- [apps/api/src/modules/closing/closing-cutoff.service.ts](apps/api/src/modules/closing/closing-cutoff.service.ts)
  and [workflows/workflow-escalation.service.ts](apps/api/src/modules/workflows/workflow-escalation.service.ts):
  hourly jobs.

## Contracts and data

NestJS controllers and Swagger decorators define the HTTP API. The generated
snapshot at `contracts/openapi/openapi.json` is the committed review artifact,
while `packages/contracts` supplies runtime Zod validation. `@ApiContract` puts
those schemas into the description; it never validates. Swagger UI is
available at `/api/docs` only when `NODE_ENV` is `development` or `test`.

Prisma models and migrations live under `packages/database/prisma`. They cover
people, employment appointments, organization units, bookings, absences,
rosters, workflows, closing periods, time accounts, audit entries, outbox
events, webhook attempts, terminal health, HR imports, projects, lifecycle
plans, private-document metadata, and export artifacts. Encrypted document
objects use the database package's filesystem adapter. See the
[university HR guide](docs/UNIVERSITY-HR.md) for the appointment and personnel
model.

The Prisma schema has more than 50 models. This diagram shows only the core
that time recording, leave, rosters, and closing share:

```mermaid
erDiagram
  OrganizationUnit ||--o{ OrganizationUnit : parent
  OrganizationUnit ||--o{ Person : contains
  Person ||--o{ EmploymentAssignment : holds
  EmploymentAssignment ||--o{ Booking : records
  TimeType ||--o{ Booking : classifies
  EmploymentAssignment ||--o{ Absence : requests
  EmploymentAssignment ||--o{ WorkflowInstance : scopes
  OrganizationUnit ||--o{ Roster : plans
  Roster ||--o{ Shift : contains
  Shift ||--o{ ShiftAssignment : staffs
  EmploymentAssignment ||--o{ ShiftAssignment : fills
  ClosingPeriod ||--o{ ExportRun : produces
```

`EmploymentAssignment` is the appointment that bookings, absences, time
accounts, and shift assignments belong to. A person can hold several
appointments. `WorkflowInstance` points to the record it decides through
`entityType` and `entityId` (for example `Absence`), not through a foreign key.
A booking, shift or on-call window needs its appointment and unit, so it uses the
terms in force at its start; absences and time accounts need one set of terms for
their whole range.
`ClosingPeriod` stores an optional `organizationUnitId` without a relation;
`null` means the period covers all units. `AuditEntry` and `DomainEventOutbox`
have no foreign keys and can reference any record.

Related writes use Prisma transactions when state, audit, or outbox updates
must be atomic. A committed database trigger rejects `UPDATE` and `DELETE` on
audit rows. It does not provide cryptographic tamper evidence or protect against
a privileged database administrator or `TRUNCATE`.

## Generated files

`make generate` produces two committed files:

- `contracts/openapi/openapi.json` from the built NestJS application; and
- `packages/domain/src/generated/schema-contracts.ts` from the `core-*` JSON
  Schemas in `schemas/domain`.

Change the owning source and regenerate these files instead of editing them
directly.

## Build, CI, and deployment

This diagram shows what runs on a pull request and how the browser demo is
published:

```mermaid
flowchart LR
  pr[Pull request to main] --> ci[ci.yml validate job]
  ci -->|make generate, git diff| gen[Generated files unchanged]
  ci -->|pnpm audit| audit[No high advisories]
  ci -->|"make setup, seed, make check"| check[Checks on Postgres 16]
  ci -->|make build| build[Turborepo build]
  pr --> codeql[codeql.yml]
  manual[Manual dispatch] --> pages[pages.yml]
  pages -->|build-pages-demo.mjs| site[GitHub Pages demo]
```

`ci.yml` starts on pull requests to `main` and on manual dispatch, but its jobs
run only for Dependabot pull requests and manual dispatch: other pull requests
are not checked by themselves. When a pull request changes only the README or
demo files, it builds and verifies the demo instead of running the full
validation.
CodeQL also runs on pushes to `main` and on alpha tags. The Pages demo is
published only by manual dispatch. No workflow deploys the API or web
application.

Where in the code:

- [.github/workflows/ci.yml](.github/workflows/ci.yml),
  [codeql.yml](.github/workflows/codeql.yml),
  [pages.yml](.github/workflows/pages.yml)
- [Makefile](Makefile) and [scripts/check.sh](scripts/check.sh): local and CI
  check targets.
- [turbo.json](turbo.json): task graph for build, lint, typecheck, and test.

Turborepo builds shared packages before the applications. The production start
commands run built API and web output, but they do not migrate the database,
terminate TLS, supervise processes, or roll back a release. The API reads its
environment from the process; the web application follows Next.js environment
file handling.

This repository has no application Dockerfile, published image, production
topology, secret manager, monitoring stack, alert delivery, or backup-retention
policy. [Operations](docs/OPERATIONS.md) and [Security](docs/SECURITY.md) list
what a deployment must provide. [ADR-002](docs/design-decisions/002-deployment-strategy.md)
records why deployment infrastructure remains outside this repository.

## Code map

Read the code in this order:

| Path                                                                             | Responsibility                                                |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [apps/api/src/main.ts](apps/api/src/main.ts)                                     | API process bootstrap                                         |
| [apps/api/src/app.module.ts](apps/api/src/app.module.ts)                         | Lists every feature module                                    |
| [apps/api/src/platform](apps/api/src/platform)                                   | Auth guards, HTTP validation and filters, transaction locks   |
| [apps/api/src/modules](apps/api/src/modules)                                     | One folder per feature; start with `attendance` and `absence` |
| [apps/api/src/application/ports](apps/api/src/application/ports)                 | Cross-feature ports such as workflow effects                  |
| [packages/domain/src](packages/domain/src)                                       | Pure time, leave, roster, workflow, and closing rules         |
| [packages/policy](packages/policy)                                               | Versioned working-time and leave policies                     |
| [packages/contracts](packages/contracts)                                         | Zod schemas used by the API and the web client                |
| [packages/database/prisma/schema.prisma](packages/database/prisma/schema.prisma) | Prisma data model; migrations live next to it                 |
| [apps/web/src/app/[locale]](apps/web/src/app/[locale])                           | One folder per screen, such as `dashboard` and `approvals`    |
| [apps/web/src/platform/http](apps/web/src/platform/http)                         | Browser API client and token context                          |
| [scripts/check-architecture.mjs](scripts/check-architecture.mjs)                 | Enforces the dependency and feature boundaries above          |

## Making architectural changes

- Put new API behavior in the feature that owns the affected records.
- Expose deliberate cross-feature APIs through `public.ts` or an application
  port.
- Put deterministic calculations in `packages/domain` and data-driven rules in
  `packages/policy`.
- Add HTTP and event shapes to `packages/contracts`, then regenerate and review
  OpenAPI.
- Change persisted data through the Prisma schema and a committed forward
  migration.
- Keep provider and transport code in integrations rather than the domain
  package.
- Add user-visible text to both German and English message catalogs.

[ADR-005](docs/design-decisions/005-modular-monolith-boundaries.md) explains the
modular-monolith choice. [Capabilities](docs/product-specs/README.md) describes
the product behavior implemented by these modules.
