# Operations

This guide covers the maintenance commands included in the repository. A real
deployment still needs its own process supervision, secrets, monitoring,
incident response, backup retention, and rollback procedures.

## Run PostgreSQL locally

```bash
docker compose up -d
docker compose ps
```

Compose runs PostgreSQL 16 at `127.0.0.1:5433` with development credentials and
does not include an identity provider. Stop it without deleting its volume:

```bash
docker compose down
```

To remove the local volume, first confirm the `DATABASE_URL` and Compose project,
then use the guarded command:

```bash
CUEQ_DELETE_LOCAL_DATA=DELETE_LOCAL_DATA make clean-local-data
```

This permanently deletes the selected Compose data. Never use it for a database
that must be retained.

### Database time zone

The database stores UTC without a time zone, and column defaults follow the
session's time zone. The API therefore refuses to start outside development and
test when `SHOW TimeZone` is not `UTC`; in development and test it logs a
warning. PostgreSQL installed from a Linux package often uses the machine's time
zone. Set UTC for the database user of `DATABASE_URL`, which any role may do for
itself, then restart the API:

```sql
ALTER ROLE <user> SET timezone TO 'UTC';
```

## Start built applications

Development uses `make dev`. To run compiled applications, start the API and web
commands in separate terminals or supervised processes:

```bash
make build
./scripts/pnpm.sh --filter @cueq/api start:prod
./scripts/pnpm.sh --filter @cueq/web start
```

The API command starts Node without an environment-file flag. Next.js may load
its standard environment files when the web process starts. Neither command
applies migrations, terminates TLS, supervises the other process, or provides
rollback. Supply the intended runtime environment and manage those concerns in
the deployment platform. The API has no rate limit, so set one at the reverse
proxy, at least per client address.

On SIGTERM the API finishes running requests, stops its jobs, and closes its
database connections. If it cannot start, it logs the reason and exits with
code 1.

## Apply migrations and load synthetic data

The migration, seed, reset and webhook maintenance commands read the
repository-root `.env`; an exported variable wins over the file. Check which
database they will use before running them.

Apply migrations that are already committed:

```bash
./scripts/pnpm.sh --filter @cueq/database db:migrate:deploy
```

Some migrations check the existing data first, or create a unique index, and
stop when rows conflict: `20260714170000` (duplicate terminal batches or export
runs), `20260714173000` (more than one active policy, duplicate webhook
attempts), `20260907120000` (workflows without a resolvable subject) and
`20261101120000` (duplicate global closing periods). Prisma then records the
migration as failed and refuses further deployments. Fix the data, check that
the failed migration left no changes behind, mark it as rolled back and deploy
again:

```bash
./scripts/pnpm.sh --filter @cueq/database exec node --env-file-if-exists=../../.env \
  node_modules/prisma/build/index.js migrate resolve --rolled-back <migration_name>
```

`20260907120000_employment_assignments` also backfills bookings, absences, time
accounts, shifts and on-call records inside one transaction, which locks those
tables. Apply it to an existing database in a maintenance window with the API
stopped.

After changing Prisma locally, create and review a migration before regenerating
contracts:

```bash
make db-migrate
make generate
make openapi-check
```

Before applying `20261101120000_closing_period_global_unique` to an existing
database, check for duplicate global closing periods and merge or remove them,
or the migration's unique index fails:

```sql
SELECT "periodStart", COUNT(*) FROM closing_periods
WHERE "organizationUnitId" IS NULL GROUP BY 1 HAVING COUNT(*) > 1;
```

### Before upgrading: units and models from earlier HR imports

Earlier versions of the HR import gave new units and work-time models ids such as
`ou_verwaltung` and `wtm_teilzeit_50`. The current contracts refuse these ids,
and no migration renames them. Look for them before you upgrade:

```sql
SELECT 'unit' AS kind, id, name FROM organization_units WHERE id LIKE 'ou\_%'
UNION ALL
SELECT 'work-time model', id, name FROM work_time_models WHERE id LIKE 'wtm\_%';
```

Until the rows found are renamed:

- people whose unit has such an id cannot use the web client, which refuses
  their profile;
- creating or changing anything that names such a unit or model is refused, for
  example appointment terms, rosters, closing periods, on-call rotations and
  projects, and so are reports for such a unit.

A later HR import finds these records by name and keeps their ids. Renaming
rewrites stored data: ids are repeated in other tables, partly without a foreign
key (for example the target of an organisation-wide grant). Plan it with your
database administrator, with a backup you have tried to restore and a
maintenance window with the API stopped.

Apply schema changes only through migrations; `prisma db push` would leave out the
SQL-only triggers, partial indexes and check constraints. The following commands load
or replace the selected synthetic dataset; they are not schema migrations:

```bash
./scripts/pnpm.sh --filter @cueq/database db:seed:baseline
./scripts/pnpm.sh --filter @cueq/database db:reset:baseline
./scripts/pnpm.sh --filter @cueq/database db:seed:demo
./scripts/pnpm.sh --filter @cueq/database db:reset:demo
```

## Check service health

The public liveness endpoint confirms that the API process can answer:

```bash
curl http://localhost:3001/health
```

HR users and administrators can inspect operational state with an authenticated
request:

```bash
curl -H 'Authorization: Bearer <token>' http://localhost:3001/health/ready
```

Readiness queries PostgreSQL for terminal, HR import, export, and recorded
backup/restore status. It returns HTTP 200 with `ok` or `degraded`; it is not a
dedicated database-connectivity probe.

Terminal integration health uses its own shared token:

```bash
curl -H 'x-integration-token: <token>' http://localhost:3001/v1/terminal/health
```

The repository does not expose metrics, traces, dashboards, log shipping, or
alert delivery.

## Import HR and terminal data

The endpoints of the terminal gateway require `TERMINAL_GATEWAY_TOKEN`. HR import
endpoints require `HR_IMPORT_TOKEN`. Production has no fallback values.

HR master data is imported through the API. Every import runs in one
transaction, takes an advisory lock and records an `HrImportRun`:

```bash
curl -X POST http://localhost:3001/v1/hr/import-runs \
  -H 'x-integration-token: <HR_IMPORT_TOKEN>' -H 'content-type: application/json' \
  -d '{"source":"FILE","sourceFile":"people.csv","csv":"externalId,firstName,lastName,email\nE1,Ada,Lovelace,ada@example.test"}'
```

Set `HR_PROVIDER_MODE=http` to use the configured master-data service through the
API. The operator remains responsible for provider acceptance, scheduling, and
production credentials. Schedule imports outside working hours: the run holds a
lock on each changed person until it commits, and it blocks changes to
appointments and closing periods.

Columns (CSV) or fields (JSON):

| Name                                           | Meaning                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `externalId`, `firstName`, `lastName`, `email` | Required. `externalId` is the staff number.                                                                              |
| `role`                                         | Optional. See `HR_IMPORT_ASSIGNABLE_ROLES` in [configuration](CONFIGURATION.md).                                         |
| `organizationUnit`, `workTimeModel`            | Optional, matched by exact name; missing ones are created. A blank cell is an error.                                     |
| `weeklyHours`, `dailyTargetHours`              | Optional. Hours of this person's appointment; a stored work-time model keeps its own. A new model needs both or neither. |
| `supervisorExternalId`                         | Optional. Absent column: unchanged. Blank cell or `null`: no supervisor.                                                 |
| `employmentStartDate`                          | Needed for new people once any month is in review, closed or exported.                                                   |
| `employmentEndDate`                            | May end an appointment that has no end date, from today on. Other differences are refused.                               |
| `changeDate`                                   | First day (after today) of a new unit, supervisor, work-time model or hours of a known person.                           |

A column that is absent leaves the stored value unchanged. A change to an
appointment is written as a new dated term, by the same rules as in the people
module: later records, locked months and open leave requests are treated alike.

The import takes over every row it can. A row it cannot take over is left out
completely and listed in `summary.issues` with `externalId` and a reason; the run
is then `PARTIAL` (HTTP 201), or `FAILED` if nothing could be imported (HTTP 422).
Read `issues` after every run. Common reasons:

- `START_DATE_REQUIRED`, `NEW_HIRE_IN_LOCKED_PERIOD`: the new appointment would
  change a locked month. Send the true start date, or reopen the month and import
  again.
- `CHANGE_DATE_REQUIRED`, `CHANGE_DATE_NOT_IN_FUTURE`: send `changeDate` or change
  the appointment in cueq.
- `SEVERAL_APPOINTMENTS`, `NO_CURRENT_APPOINTMENT`: change the appointment in cueq.
- `ROLE_NOT_ASSIGNABLE`: the rest of the row is imported, the role stays. The
  import gives or takes away only the roles in `HR_IMPORT_ASSIGNABLE_ROLES`, and
  no screen changes a role. To assign another one, add it to the variable
  together with the person's current role, restart the API and import again.
- `SUPERVISOR_NOT_FOUND`, `SUPERVISOR_CYCLE`: the person is imported, the
  supervisor link stays as it is. A supervisor who is neither stored nor imported
  by the file counts as not stated.

The summary also lists `termsAppended`, `reviewRequired` (planned shifts or
rotations in the old unit), `missingFromFeed` (current staff with a staff number
that the source did not contain; at most 500 are named, nothing is changed) and
`supervisorsWithoutApprovalRole` (named supervisors without an approver role. They
can decide leave, booking corrections and overtime of their reports, but not plan
rosters, sign off a month or name a substitute). A file without any person is rejected.

### Register terminals

A terminal must be registered before it can import or send heartbeats. An unknown
or inactive `terminalId` is refused with `TERMINAL_NOT_REGISTERED`, so a typing
error no longer creates a device. Administrators use:

```text
GET   /v1/terminal/devices        (also HR)
POST  /v1/terminal/devices        {"terminalId":"T-01","name":"Main gate"}
PATCH /v1/terminal/devices/:id    {"isActive":false}
```

Heartbeats update the device and are kept for 30 days. They do not appear in the
audit trail.

### Import terminal records

A gateway sends batches without a person; HR users and administrators can upload
the same bodies with their bearer token to `/v1/terminal/sync/batches` and
`/v1/terminal/sync/batches/file`:

```bash
curl -X POST http://localhost:3001/v1/terminal/batches \
  -H 'x-integration-token: <TERMINAL_GATEWAY_TOKEN>' -H 'content-type: application/json' \
  -d '{"terminalId":"T-01","records":[{"personExternalId":"E1","timeTypeCode":"WORK","startTime":"2026-03-02T07:00:00Z","endTime":"2026-03-02T11:00:00Z"}]}'
```

`POST /v1/terminal/batches/file` takes a CSV file in the field `csv`. The gateway
gets no `absenceNotices`; HR reads the whole result with
`GET /v1/terminal/sync/batches/:id`.

Each record names its person with either `personId` (the cueq id) or
`personExternalId` (the staff number from the HR import, `externalId`), never
both. A CSV file needs the columns `timeTypeCode`, `startTime` and one of the two
person columns; `endTime`, `assignmentId` and `note` are optional. Times need a
UTC offset or `Z`.

The file must use commas. A quote inside an unquoted field, a row with a
different number of cells than the header, or a file without data rows rejects the
file and names the line. Rows with invalid values are left out and listed in
`malformedRowDetails` with line, field and reason (the first 100).

A record that cannot be imported never rejects the file. It is listed with person
and start:

| Result                                 | Meaning                                                     |
| -------------------------------------- | ----------------------------------------------------------- |
| `conflictFlags: UNKNOWN_PERSON`        | No person with this id or staff number                      |
| `conflictFlags: NO_ASSIGNMENT`         | No appointment covers the punch                             |
| `conflictFlags: ASSIGNMENT_REQUIRED`   | Several appointments; the record needs an `assignmentId`    |
| `conflictFlags: TERMS_CHANGE`          | The contract terms change during the punch                  |
| `conflictFlags: CLOSING_LOCKED`        | The month is locked; also recorded in the audit trail       |
| `conflictFlags: ABSENCE_CONFLICT`      | Approved leave on that day in Berlin time                   |
| `conflictFlags: BOOKING_OVERLAP`       | Another booking covers the time                             |
| `conflictFlags: COVERED_BY_DEPLOYMENT` | A recorded on-call deployment already counts this time      |
| `conflictFlags: IN_THE_FUTURE`         | The time lies after tomorrow; check the terminal clock      |
| `unknownTimeTypes`                     | The time type does not exist or is switched off             |
| `absenceNotices`                       | Imported, but the person is sick, travelling or in training |

Send the same file again after fixing the cause: only the skipped records are
tried again, the others count as `duplicates`. A cumulative file recognises
punches that are already imported, also when a correction has changed or
cancelled their booking since. A finished record completes the open booking with the same person,
time type and start (`completed`).

Only a conflict with another write (`PERSON_WRITE_IN_PROGRESS`,
`CLOSING_PERIOD_WRITE_IN_PROGRESS`, `TERMINAL_INGESTION_IN_PROGRESS`,
`ASSIGNMENT_CHANGED`) fails the whole file with 409. Nothing is stored then; send
it again.

## Dispatch webhooks

HR users and administrators can create endpoints and inspect outbox and delivery
state. Only administrators can request a dispatch and change an endpoint:

```text
POST  /v1/integrations/webhooks/dispatch
GET   /v1/integrations/webhooks/dispatch-jobs/:id
PATCH /v1/integrations/webhooks/endpoints/:id                 {"isActive":false}
POST  /v1/integrations/webhooks/endpoints/:id/rotate-secret
POST  /v1/integrations/events/outbox/requeue                  {"eventIds":["..."]}
```

A deactivated endpoint gets nothing more. Events that were waiting for it are not
delivered after it is reactivated once a dispatch has run in between: without
another receiver they become `SKIPPED`, with one they count as delivered.
Rotating returns the new signing secret
once and applies at once, so the receiver must accept the new secret before the
next delivery. To change a URL, register a new endpoint and deactivate the old one.

On the integrations screen administrators start a dispatch with “Send now”.
The POST returns HTTP 202 with `{jobId,status}`. Poll the GET endpoint for state,
counters, timestamps, and sanitized failure codes.

One request snapshots at most `WEBHOOK_DISPATCH_BATCH_SIZE` eligible events in
creation and ID order. A concurrent request receives the active job. The API
polls existing jobs at startup and every 30 seconds. New outbox entries do not
create a job by themselves unless `WEBHOOK_AUTO_DISPATCH_SECONDS` is set. Then the
API checks every 30 seconds and starts a batch when events are due and the
configured pause is over. Several API processes share one active job. Automatic
delivery sends personnel events without a person deciding each time, so it is off
by default. Without it, plan for the volume: every web and terminal booking is an
event, and one request covers one batch.

An endpoint receives events from its registration on, not the history before it.
Events without a receiver become `SKIPPED`. Events are processed in order for each endpoint;
independent endpoints run in waves of eight. Leases and worker generations allow
an interrupted batch to be reclaimed without two workers finalizing it.

`SUCCEEDED` means the finite batch finished, including any delivery or
configuration failures recorded for its items. Delayed retries need another
dispatch. An endpoint whose signing secret cannot be read fails alone; the others
still get the event. After `WEBHOOK_MAX_ATTEMPTS` failures an event waits until an
administrator requeues it, by id or, with an empty body `{}`, together with all
other exhausted events. Endpoints that already have it do not get it again.
Delivery is at least once, so a receiver may see the
same event after a crash between its response and database finalization. Use the
event ID for deduplication. During recovery, leave job and item records in place;
expired leases are reclaimed automatically.

Set `WEBHOOK_EVENT_RETENTION_DAYS` to delete delivered and skipped events with
their delivery records after that time. Without it they are kept for good.

## Create the first capability grants

The API refuses a grant for oneself, so an installation with one administrator
starts with a command on the server. It grants the named rights with scope
`GLOBAL`, without end date, and writes `CAPABILITY_GRANTED` audit entries with
the actor `system:bootstrap`. It works only while the database holds no grant
that is still active, so name every right the first administrator needs in one
run. Without `--apply` it only reports what it would do.

```bash
./scripts/pnpm.sh --filter '@cueq/api...' build
node --env-file-if-exists=.env apps/api/dist/commands/bootstrap-capability-grant.js \
  --person <person id> --capability personnel.read --capability personnel.manage \
  --reason "First administrator"
```

Run the same line again with `--apply` to create the grants.

## Rotate webhook encryption keys

Inspect stored secret state without changing rows:

```bash
make webhook-secrets-check
```

Before a legacy-secret migration or key rotation:

1. Stop old API and dispatcher instances.
2. Prevent new dispatch requests and drain database writes.
3. Verify a current backup.
4. Inject the new `WEBHOOK_SECRET_ENCRYPTION_KEY`.
5. During rotation, provide the old key as
   `WEBHOOK_SECRET_PREVIOUS_ENCRYPTION_KEY`.

Then run:

```bash
WEBHOOK_SECRET_MAINTENANCE_CONFIRMED=1 make webhook-secrets-migrate
make webhook-secrets-check
```

The migration validates every row before applying changes in one transaction
and does not print secret material.

## Closing and exports

The API checks closing cut-off and workflow escalation every hour. Closing
writes use role checks, period locks, and transactions. Export activity and
downloads are audited, but creating an artifact does not mean a payroll provider
accepted it. Review closing configuration and export handling with the
responsible HR, payroll, privacy, and employee-representation owners before
deployment.

## Verify backup and restore

The supplied drill runs `pg_dump`, restores into a temporary database, compares
table counts and checksums, drops that database, and records a successful result
in the source audit table. It needs Docker, access to the PostgreSQL server,
permission to create and drop a database, and known non-empty person and audit
data.

After Prisma generation, build the database workspace and run:

```bash
./scripts/pnpm.sh --filter @cueq/database build
node scripts/backup-restore-verify.mjs --json
```

`POSTGRES_CLIENT_IMAGE` selects the PostgreSQL client image. Run the drill only
against an approved source database.

The client container receives the TLS settings of `DATABASE_URL` (`sslmode`,
`sslrootcert`, `sslcert`, `sslkey`, and Prisma's `sslaccept`); certificate and key
files need absolute paths and are mounted read-only. `sslaccept=strict` becomes
`verify-full`. Other `ssl` parameters, such as `sslidentity`, stop the run. With a
database on `localhost` the container connects to `host.docker.internal`, so
`verify-full` needs a certificate that names that host.

The application can stay in use during the drill: the source is hashed inside one
repeatable-read transaction, and `pg_dump` reads the snapshot that transaction
exports. The transaction stays open until the dump and the source hash are done
(limit six hours), so an `idle_in_transaction_session_timeout` on the server must
be longer than `pg_dump` takes.

Report format 3 visits every generated Prisma model in ID-ordered pages of 500
inside a repeatable-read snapshot and hashes canonical records incrementally. It
stores counts and hashes, not full row data, and cannot be compared with format
1 or 2 reports. When private documents are configured, the report also contains
an encrypted-object manifest. The drill decrypts and checks each object, copies
its encrypted bytes to a separate private directory, and verifies the restored
records against that copy. Missing objects, keys, or matching checksums fail the
run.

This tool does not schedule backups or define retention, off-site storage, WAL
archiving, recovery time, or recovery point objectives.

## Recover private document uploads

An upload records a durable intent before writing encrypted bytes. The document
version and committed intent are finalized in one database transaction, so a
lost response does not cause immediate deletion.

The API checks pending uploads older than 24 hours at startup and every 30
seconds, 100 at a time. Recovery locks the same intent row used by finalization,
keeps objects referenced by committed versions, and commits a failed intent
before deleting abandoned bytes. Missing paths remain eligible for retry, which
protects a delayed writer from leaving an untracked object. Storage errors leave
cleanup pending and produce a warning with the upload ID and error code; one
failing object does not hold up the others.

A failed download logs the document ID, version ID, and error code. A checksum
or authentication-tag failure also records `DOCUMENT_INTEGRITY_FAILED` in the
audit log. Treat it as possible tampering or storage damage.

Back up the database, encrypted objects, and encryption keys through separate
protected channels. The restore drill checks database and object consistency;
the operator owns key custody and restoration. Document retention is
non-destructive by default.

## Retire a document key

Changing the active key affects new objects only. To retire a key, for example
after it leaked:

1. Add the new key to `DOCUMENT_ENCRYPTION_KEYS`, keep the old one, set
   `DOCUMENT_ACTIVE_KEY_ID` to the new key, and restart every API process.
2. Back up the database and the encrypted objects.
3. Build the API, then run the dry run with the same database and document
   settings as the API. `pending` counts the versions per old key.

   ```bash
   node apps/api/dist/commands/reencrypt-documents.js
   ```

4. In a maintenance window, apply the change. A download that runs while its
   version is moved can fail once.

   ```bash
   node apps/api/dist/commands/reencrypt-documents.js --apply --maintenance-window-confirmed
   ```

5. Repeat the dry run until `pending` is empty, then remove the old key from
   `DOCUMENT_ENCRYPTION_KEYS` and restart the API.

Each version is decrypted and verified, written as a new object, read back, and
swapped in one transaction. The old object is then removed by upload recovery;
`removalPending` counts objects that recovery still has to remove. A version
listed under `failed` keeps its old object and key, so do not remove that key
before the cause is fixed. The command records `DOCUMENT_REENCRYPTED` as
`system:document-reencryption`, marked as automatic.

Backups made earlier still contain objects under the old key, and restoring them
needs it. Keep it offline for as long as you keep those backups. A leaked key
also still opens any copy of the old objects that left your control.

## Troubleshooting

A Prisma `P1001` error means the configured database cannot be reached:

```bash
docker compose ps
docker compose logs postgres
```

For dependency or compiler mismatches, reinstall the lockfile graph and verify
the toolchain:

```bash
./scripts/pnpm.sh install --frozen-lockfile
./scripts/pnpm.sh toolchain:verify
```

API startup fails deliberately for an invalid webhook key, mock authentication
in production, unsupported provider settings, or an incomplete OIDC or SAML setup.
Browser requests through `/api` use the local rewrite; direct browser origins
must appear in `CORS_ORIGINS`. See [Security](SECURITY.md) before operating with
real data.
