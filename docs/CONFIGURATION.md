# Configuration

cueq reads runtime settings from environment variables. `make dev`, `make setup`,
the database migration, seed and reset commands, and the webhook secret
maintenance load the repository-root `.env` with Node's environment-file parser;
a variable that is already exported wins over the file. `make dev` hands the
applications the variables listed in the `dev` task in `turbo.json`. The API's
production command starts Node without an environment-file flag, so its
supervisor or platform must inject the environment. Next.js may load its own
standard environment files when the web application starts.

Copy `.env.example` for local development. Never commit a populated environment
file, token, credential, or encryption key.

## API and browser access

| Variable                 | Default                                              | Description                                                                                                                                                                                              |
| ------------------------ | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`               | unset                                                | Only `development` and `test` enable mock authentication, Swagger and development CORS defaults; every other value, including unset, is treated as production. `make dev` sets `development` when unset. |
| `DATABASE_URL`           | local scripts use PostgreSQL on `localhost:5433`     | Prisma connection URL                                                                                                                                                                                    |
| `PORT`                   | `3001`                                               | API port                                                                                                                                                                                                 |
| `CUEQ_DEV_HOST`          | `127.0.0.1` outside production                       | Development bind address for the API and web app                                                                                                                                                         |
| `CUEQ_ENV_FILE`          | `.env`                                               | Environment file read by `make dev` (not by the database commands)                                                                                                                                       |
| `CORS_ORIGINS`           | local origins outside production; none in production | Comma-separated browser origins; `*` permits any origin                                                                                                                                                  |
| `CORS_ALLOW_CREDENTIALS` | `false`                                              | Enables credentialed CORS                                                                                                                                                                                |
| `CUEQ_API_ORIGIN`        | `http://localhost:3001`                              | Where the web server forwards `/api` requests; read when the web app is built, so set it for `make build` and rebuild after a change                                                                     |

Changing `CUEQ_DEV_HOST` does not change CORS. A production browser deployment
should list its exact origins. The API rejects `CORS_ORIGINS=*` together with
`CORS_ALLOW_CREDENTIALS=true`.

## Database TLS

Prisma does not verify the server certificate by default, and it does not know
the libpq modes `verify-ca` and `verify-full`: it treats an unknown `sslmode` as
`prefer`. For a database reached over a network, require TLS and verification in
`DATABASE_URL`:

```text
?sslmode=require&sslaccept=strict&sslcert=/absolute/path/to/server-ca.pem
```

Here `sslcert` is the certificate authority of the server. A client certificate
is passed to Prisma as `sslidentity` (PKCS #12), which the backup drill cannot
use.

## Authentication

Set `AUTH_PROVIDER` to `mock`, `oidc`, or `saml`. Mock authentication is rejected
unless `NODE_ENV` is `development` or `test`. If `AUTH_PROVIDER` is absent, the
legacy `AUTH_MODE` setting is used; it accepts `mock` or `oidc` and otherwise
selects OIDC when an issuer URL is present. With none of these set, the API
defaults to mock in development and test and refuses to start elsewhere.

The API refuses to start when a setting of the selected provider is missing. The
message names the variable, never its value.

OIDC requires:

- `OIDC_ISSUER_URL`, the issuer exactly as it appears in the `iss` claim; and
- `OIDC_CLIENT_ID`, the required audience (`aud`). Keycloak adds the client ID to
  access tokens only through an audience mapper, so configure one.

The API reads the address of the signing keys once from
`<issuer>/.well-known/openid-configuration`. Set `OIDC_JWKS_URI` if the issuer
publishes no metadata or the API cannot reach it. Outside development and test,
all of these addresses must use HTTPS. Tokens must carry `exp` and be signed with
RS256, PS256, or ES256. If the keys cannot be loaded, requests are answered with
503 instead of 401.

The SAML option expects a JWT from an external SAML bridge. cueq does not speak
the SAML protocol directly. Configure:

- `SAML_ISSUER`;
- `SAML_AUDIENCE`; and
- `SAML_JWT_SECRET`, the shared secret for HS256, HS384, or HS512 verification,
  at least 32 bytes long.

The bridge must set `exp` and `iat`. A token is refused 12 hours after `iat` even
if `exp` is later, and also when `iat` is more than 30 seconds in the future, so
keep the clocks of both systems synchronized.

Both providers need a text `email` claim and a subject:

| Variable             | Default | Description                                        |
| -------------------- | ------- | -------------------------------------------------- |
| `AUTH_SUBJECT_CLAIM` | `sub`   | Claim whose value equals the person's `externalId` |

The value must be the `externalId` from the HR import; otherwise nobody can sign
in. Many providers, Keycloak among them, put their own identifier in `sub`. In
that case, have the provider send the staff number in a claim of its own and name
it here. Choose a claim that people cannot edit themselves. The API refuses bearer
tokens longer than 8,192 characters; leave long lists such as group memberships
out of the token.

Local Compose has no identity provider. Use `AUTH_PROVIDER=mock` for local
evaluation or connect a separately managed issuer.

## HR and terminal integrations

| Variable                     | Default                                      | Description                                                  |
| ---------------------------- | -------------------------------------------- | ------------------------------------------------------------ |
| `TERMINAL_GATEWAY_TOKEN`     | `dev-terminal-token` in development and test | Token for terminal heartbeats, health and batches            |
| `HR_IMPORT_TOKEN`            | `dev-hr-token` in development and test       | Token for HR import routes                                   |
| `HR_PROVIDER_MODE`           | `stub`                                       | `stub` or `http`; any other value stops the start            |
| `HR_IMPORT_ASSIGNABLE_ROLES` | `EMPLOYEE,TEAM_LEAD,SHIFT_PLANNER`           | Roles the HR import may give or take away                    |
| `HR_MASTER_API_URL`          | unset                                        | URL for the HTTP HR provider                                 |
| `HR_MASTER_API_TOKEN`        | unset                                        | Optional bearer token sent to the provider                   |
| `HR_MASTER_API_TIMEOUT_MS`   | `10000`                                      | Provider timeout, limited to 100 through 60,000 milliseconds |

Production has no fallback integration tokens; the API logs a warning at startup
for each one that is missing. The stub provider returns no records, which the
import rejects; outside development and test it answers 503. An HTTP provider URL may not
contain credentials and must use HTTPS in production.

`HONEYWELL_PROTOCOL` remains in the local template for compatibility, but the
application does not use it to select a protocol. Terminal CSV imports currently
use `HONEYWELL_CSV_V1`.

## Webhooks

Generate a local encryption key with `openssl rand -base64 32`. The result is
the canonical base64 form of the required 32-byte key.

| Variable                                 | Default                                 | Description                                                                                                         |
| ---------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `WEBHOOK_SECRET_ENCRYPTION_KEY`          | none                                    | Active key used to encrypt signing secrets                                                                          |
| `WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY` | unset                                   | Old key available only during migration or rotation                                                                 |
| `WEBHOOK_ALLOW_PRIVATE_TARGETS`          | `false`; `true` in development and test | Registration only: accepts private/loopback URLs and `http` in production; delivery still requires public addresses |
| `WEBHOOK_DISPATCH_BATCH_SIZE`            | `50`                                    | Most events claimed by one authorized dispatch                                                                      |
| `WEBHOOK_MAX_ATTEMPTS`                   | `5`                                     | Delivery attempt limit                                                                                              |
| `WEBHOOK_REQUEST_TIMEOUT_MS`             | `5000`                                  | Deadline for one delivery, in milliseconds                                                                          |
| `WEBHOOK_CLAIM_LEASE_MS`                 | 15-minute minimum                       | Worker lease; never less than the internal minimum or twice the request timeout                                     |
| `WEBHOOK_AUTO_DISPATCH_SECONDS`          | unset                                   | Starts a batch by itself when events are due, this long after the last one at the earliest; checked every 30 s      |
| `WEBHOOK_EVENT_RETENTION_DAYS`           | unset                                   | Deletes delivered and skipped events after this many days; checked hourly                                           |

An endpoint can subscribe to these events:

| Event                | Sent when                                                                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `booking.created`    | A booking is added on the web, by a terminal import, by a post-close correction or as an on-call deployment                                   |
| `booking.ended`      | A running booking gets its end, on the web or by a terminal import                                                                            |
| `booking.updated`    | A correction changed or cancelled a booking (carries the `workflowId`), or a recorded, changed or removed on-call deployment did (without it) |
| `closing.completed`  | A closing period was approved                                                                                                                 |
| `export.ready`       | A new payroll file was created; `revision` and `supersedesExportRunId`                                                                        |
| `violation.detected` | An approval was refused, or the cut-off found errors in the period                                                                            |

The closing settings count as unset when empty; any other unusable value stops
the start, except `CLOSING_TIMEZONE`, which falls back to `Europe/Berlin`. `export.ready` replaces every file of the same period that was
announced before: `supersedesExportRunId` names the latest one, or is null. A
correction round that ends with the same numbers announces nothing.

Booking events carry `personId`, `assignmentId`, `timeTypeCode` and `source`, not
the times.

Keep private-target access disabled except in isolated test environments. Use
the key-rotation procedure in [Operations](OPERATIONS.md).

## Closing and reporting

| Variable                            | Default         | Description                                                     |
| ----------------------------------- | --------------- | --------------------------------------------------------------- |
| `CLOSING_AUTO_CUTOFF_ENABLED`       | `true`          | Enables the automatic cut-off transition                        |
| `CLOSING_ALLOW_MANUAL_REVIEW_START` | `false`         | Allows a manual review start (emergencies, local test sessions) |
| `CLOSING_CUTOFF_DAY`                | `3`             | Day of the next month, 1 through 28                             |
| `CLOSING_CUTOFF_HOUR`               | `12`            | Local hour, 0 through 23                                        |
| `CLOSING_TIMEZONE`                  | `Europe/Berlin` | IANA time zone; invalid values fall back to `Europe/Berlin`     |
| `CLOSING_BOOKING_GAP_MINUTES`       | `240`           | Booking-gap warning threshold, a whole number of at least 30    |
| `CLOSING_BALANCE_ANOMALY_HOURS`     | `40`            | Absolute balance warning threshold, above 0                     |
| `REPORT_MIN_GROUP_SIZE`             | `5`             | Minimum aggregate report group; values below 5 use 5            |

## Private document storage

Document storage remains disabled until all required settings are present:

| Variable                   | Description                                                    |
| -------------------------- | -------------------------------------------------------------- |
| `DOCUMENT_STORAGE_ROOT`    | Absolute private directory outside public or static assets     |
| `DOCUMENT_ENCRYPTION_KEYS` | JSON object mapping key IDs to base64-encoded 32-byte AES keys |
| `DOCUMENT_ACTIVE_KEY_ID`   | Key ID used for new objects                                    |
| `DOCUMENT_REMINDER_DAYS`   | Expiry reminder horizon from 1 to 365 days; default `7`        |

Provide the directory and keys through protected deployment configuration. Do
not store keys beside objects, exports, public assets, or source code. When
rotating the active key, retain every older key still referenced by an object.
To retire a key, follow
[Retire a document key](OPERATIONS.md#retire-a-document-key).

Uploads accept PDF, PNG, and JPEG files up to 10 MiB and compare the declared
MIME type with the file signature. An acknowledgement records a version, actor,
and timestamp; it is not a signature. Retention dates are metadata and do not
delete files.

## Personnel and reconciliation policy

Native HR access uses explicit capability grants created through
`/v1/hr/capability-grants`. Nobody can grant a right to themselves; the first
grants of a new installation come from a
[server command](OPERATIONS.md#create-the-first-capability-grants). An overlapping
grant of the same right, scope, and target is refused. Existing roles continue to govern time, leave,
roster, and closing features. Membership or a functional relationship does not
grant personnel access. The global `hr.reconcile` capability authorizes every
configured HR source and its outbound changes. Viewing native HR audit records
through the legacy audit browser also requires the corresponding global read
capability.

Without a grant nobody sees even their own personnel data. Instead of one grant
per person, an administrator can switch a self-service right on for everyone with
`POST /v1/hr/capability-grants/defaults` (`capability`, `reason`), and off again
with `POST /v1/hr/capability-grants/defaults/{capability}/remove`. All are off
until then. Only `personnel.read`, `profile.request`, `documents.read`, and
`documents.acknowledge` can be switched on. They apply to current staff of every
role, for their own data only; former staff keep only their stored grants. Both
changes are audited.

Employment groups and holiday calendars are immutable versions. Appointments
refer to those versions and snapshot their working schedule. The migrated TV-L
and NRW values are legacy reference configuration.

### Leave calculation

The `leavePolicy` of an employment group defines the leave rule.

- **Basis.** Entitlement follows the working days per week of the appointment:
  `annualEntitlementDays` times working days divided by `workDaysPerWeek`
  (TV-L §26(1)). Weekly hours count only if `termChanges.partTimeBasis` is
  `WEEKLY_HOURS`.
- **Proration.** Entry and exit during a year give a twelfth per full month of
  employment. The yearly total is rounded once: half a day or more counts as a
  day, less is dropped.
- **Differing terms.** When hours, working days or rule differ within a year, the
  terms are weighted by their calendar days. Without a `termChanges` policy the
  university default applies: `CALENDAR_DAYS`, `WORKING_DAYS`, and the rule of
  1 January (`YEAR_START`).
- **Carry-over.** Years are calculated one after the other. What remains on 31
  December moves to the next year, up to `carryOver.maxDays`. Overdrawn days move
  in full, also when carry-over is disabled.
- **Deadline.** `carryOver.forfeitureDeadline` is `MM-DD` and has to exist every
  year. Leave that starts on or before it comes out of the carry-over as a whole,
  even if it ends later.
- **First year.** The calculation starts at the opening leave balance of the
  appointment (`openingLeaveYear` and `openingLeaveDays`, the days left over at
  the start of that year), else at the year of the employment start. Without
  either it starts in the year the appointment was entered, with nothing carried,
  and the balance reports `openingBalanceMissing`.

Generic reconciliation accepts at most 500 records and 3 MB per batch. Its CSV endpoint
accepts 65,536 characters and requires `personId`, `externalRecordId`,
`expectedSourceRevision`, and `revision`; supported personnel fields may appear
as optional columns. Blank field values are omitted, while a blank expected
revision means first import. To remove a value the source no longer has, enter
`#CLEAR` in the cell; JSON imports and profile change requests use `null`. This
works for `preferredName`, `phone`, `address`, and `emergencyContact`, not for
names. Source identity and revision checks run in one
transaction, so a conflict rolls back the batch. An import cannot replace a
field owned by cueq or another source.

HR import records may include `employmentStartDate`, `employmentEndDate` and
`changeDate` in `YYYY-MM-DD` form. Start and end initialize a newly imported
person and legacy appointment; omitted dates remain unknown. For an existing
person the start date must match stored history. An end date may be added from
today on. A new appointment cannot overlap a locked closing period, but a start
date after that period can add a later hire without rewriting history. See
[operations](OPERATIONS.md) for all columns and per-row results. The HTTP
provider may leave out every field except the identity, and may send `null` for
supervisor and dates. Its answer must be UTF-8.

Time-account preparation uses monthly accounting periods stored as UTC dates;
from 2027 bookings count towards them from Berlin midnight to Berlin midnight.
Targets follow calendar dates. Whole UTC days use the
configured daily schedule and holiday dates. A partial-day appointment boundary
requires `timeAccountTargetProration: "UTC_DAY_FRACTION"` in the term policy;
without it, preparation returns a policy-required conflict. The dashboard uses
Berlin dates, weekdays, and holidays independently of stored accounting periods.

## Command-line settings

| Variable                               | Default              | Description                                                          |
| -------------------------------------- | -------------------- | -------------------------------------------------------------------- |
| `SKIP_DOCKER`                          | `0`                  | Set to `1` to keep `make setup` from starting Compose                |
| `SKIP_INSTALL`                         | `0`                  | Set to `1` to skip the frozen install in setup                       |
| `POSTGRES_CLIENT_IMAGE`                | `postgres:16-alpine` | Client image for backup and restore verification                     |
| `WEBHOOK_SECRET_MAINTENANCE_CONFIRMED` | unset                | Must be `1` before applying webhook secret migration                 |
| `CUEQ_INCLUDE_SPECIALIZED_TESTS`       | unset                | Set to `1` to include specialized contract, policy, and domain tests |
| `CUEQ_DESTRUCTIVE_SEED_TARGET`         | unset                | `<hostname>/<database>` that seed and reset commands may overwrite   |

Set `CUEQ_DESTRUCTIVE_SEED_TARGET` for a single command and never for a database
that must be kept. What the commands accept without it is described below.

## Seed and reset safety

The seed and reset commands delete the data in the selected database. They refuse
to run when `NODE_ENV` is `production`. Otherwise they accept a database on
`localhost` named `cueq` or `cueq_*` in which every person has an `@cueq.local`
email address. Any other target, or a database holding other people, needs
`CUEQ_DESTRUCTIVE_SEED_TARGET` set to exactly `<hostname>/<database>`.

## Production baseline

At minimum, the API needs `NODE_ENV=production`, a reachable `DATABASE_URL`, a
valid `WEBHOOK_SECRET_ENCRYPTION_KEY`, an OIDC or SAML-bridge provider, explicit
tokens for every machine integration in use, and exact CORS origins for browser
access.

The repository does not supply TLS termination, secret management, database or
backup encryption, retention automation, process supervision, monitoring, log
shipping, or deployment access control. These belong to the operator and target
platform.
