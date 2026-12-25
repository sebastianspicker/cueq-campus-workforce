# Security model

cueq handles workforce and absence data, including health-related information.
This page explains the controls implemented in the repository and the security
work that belongs to a deployment. It does not replace an organization-specific
security or data-protection assessment.

Report suspected vulnerabilities through the private process in
[the repository security policy](../SECURITY.md). Do not put credentials,
personal data, private hostnames, or production logs in a public issue.

## System boundaries

The main trust boundaries are the browser and Next.js application, the NestJS
API, PostgreSQL, the identity provider or SAML bridge, terminal and HR clients,
webhook destinations, and payroll export consumers.

The API makes authorization decisions. Hiding navigation or fields in the web
application is only a presentation choice. TLS termination, network policy,
database administration, disk encryption, secrets, backups, monitoring, and
incident response must be provided by the deployment environment.

## Authentication

The API selects one bearer-token provider:

- `mock` accepts named or encoded local tokens and is rejected unless
  `NODE_ENV` is `development` or `test`; unset or any other value counts as
  production.
- `oidc` verifies issuer, audience, expiry, and an RS256, PS256, or ES256 signature
  against the issuer's published keys. Role claims in the token are ignored.
- `saml` verifies an HMAC-signed JWT issued by an external SAML bridge. It must
  expire and is refused 12 hours after it was issued. cueq does not implement the
  SAML protocol itself.

OIDC and bridge tokens require `exp`, `email`, and a subject, which must equal the
person's imported `externalId`. The subject comes from `sub` or from the claim
named in `AUTH_SUBJECT_CLAIM`. The subject alone decides who signs in, so it must
come from a claim that people cannot change. If the token names another e-mail
address than the person record, the person still gets in and the audit log gets an
`IDENTITY_EMAIL_MISMATCH` entry, at most one per day and without the addresses:
HR and the identity provider often change an address on different days. Look at
these entries after changing the claim; many at once mean that it maps people
wrongly. After verifying the token, the
API resolves it to a local person and authorizes requests from the persisted
role and organization-unit data; token role claims are never used.

The browser holds the current token in React memory. It has no login redirect,
refresh-token flow, server-side session, logout protocol, or application-level
revocation. Terminal gateway and HR import routes use `TERMINAL_GATEWAY_TOKEN` and
`HR_IMPORT_TOKEN`; production has no fallback values. Provider settings are
documented in [Configuration](CONFIGURATION.md).

## Authorization

Global authentication and role guards cover normal API routes. Every registered
handler must declare itself public, provide a non-empty role allowlist, or mark
itself authenticated so the service can apply ownership or organization checks.
`apps/api/src/route-policy.test.ts` enforces this metadata rule,
holds the list of public routes, and compares every route's roles with
`route-matrix.txt` beside it, so a changed right shows in the diff. It does not
check the ownership and unit rules in the services. Public machine endpoints
still check their integration token in the service.

The database defines employee, team-lead, planner, HR, payroll, administrator,
data-protection, and works-council roles. Controllers apply broad role access;
services enforce ownership, organization unit, workflow state, and closing
state. Changes involving bookings, absence reasons, rosters, reports, audits,
exports, policy administration, or closing must review both layers.

A role's rights and request routing cover one organization unit per person: the
unit of today's term (Berlin calendar day) of their oldest current appointment,
ordered by start date and then by creation. A further appointment in another unit
brings no lead or planner rights there. The unit on the person record counts only
for people without any appointment. Approvers, delegates, and escalation targets
must be current staff.

Two rules go beyond roles. The supervisor named in an appointment may approve or
reject leave, booking corrections, and overtime of that appointment whatever their
role, so check supervisor links in the HR data. When a request escalates, the
person who held it until then may still decide it until somebody has. Neither may
hand the request on without an approver role. Nobody decides a request about
themselves.

Native personnel functions add explicit capability grants. Organizational
membership and functional relationships do not grant personnel access.
Administrators can switch a few self-service rights on for all current staff,
for their own data only ([Configuration](CONFIGURATION.md#personnel-and-reconciliation-policy));
all are off by default. The
global `hr.reconcile` capability allows all configured HR sources and their
outbound changes, so it should be assigned sparingly.

Roles and grants apply from the first to the last day of an appointment, because
accounts at the identity provider often exist earlier and stay active for months.
While no appointment is running, before the first day, between two contracts or
after the last day, the API treats a person as `EMPLOYEE` and ignores their
grants. The dates on the person record count only for people without any
appointment. Former staff can still see their own time and leave data, and keep `personnel.read` and
`documents.read` grants with scope `SELF`. The stored role and grants are not
changed, so revoke them as part of offboarding. Lifecycle automation runs with
the grants of the person who authorized a rule and stops when that person leaves.

## Requests and browser controls

- Zod schemas validate shared request and response shapes, while DTO and route
  validation reject invalid identifiers and ranges.
- Request bodies are limited to 100 KB. The bulk import, terminal batch and
  personnel reconciliation routes accept 3 MB, and
  the API checks the integration or bearer token before it reads such a body.
- Prisma parameterizes database operations.
- The API uses Helmet response headers.
- The web application sets content-type, frame, referrer, permissions, and
  legacy XSS headers.
- Localized pages receive a request nonce and an enforced Content Security
  Policy. Production blocks `eval` and inline scripts without that nonce. Inline
  styles remain allowed because current React views use style attributes.
- Production CORS starts with an empty origin allowlist. `CORS_ORIGINS=*` cannot
  be combined with `CORS_ALLOW_CREDENTIALS=true`.

## Personal and sensitive data

Time bookings, absences, salary-relevant balances, exports, audit events, and
aggregate reports are stored in PostgreSQL and exposed through role- and
scope-checked APIs. Aggregate reports enforce a minimum group size of five;
operators may raise it, but lower values fall back to five.

Absence and project reports follow stricter rules, so that two answers cannot be
subtracted from each other to reveal one person:

- They cover whole calendar months in Europe/Berlin. The reader is not counted
  as a contributor.
- If any month of a range has at least one but fewer contributors than the
  minimum, the whole range is suppressed. A month without contributors is shown
  as zero.
- A suppressed answer carries no totals and no population. The custom report
  uses the same function and then returns no rows.
- Absences are counted per month. A request that spans two months counts in
  each of them, so a range is always the sum of its months.
- Absence types below the minimum are merged into `OTHER`, together with the
  next smallest types until the merged group reaches the minimum.
- Absence reports are also suppressed if the unit had fewer people than the
  minimum in any month of the range. They cover one unit without its child
  units, and count only people who record time.

These rules do not cover changes over time: someone who requests the same month
again after a late entry can see the difference.

The repository does not automate retention, erasure, pseudonymization, or
self-service personal-data export. Export retention and payroll-provider
acceptance also remain operational responsibilities. Any new report needs a
review of its purpose, fields, grouping dimensions, small-group and cross-filter
re-identification risk, role and organization scope, audit coverage, and export
retention.

Only synthetic data may appear in seeds, screenshots, logs, examples, issues,
and repository test runs.

## Audit records

Application code appends audit entries for selected state changes and sensitive
reads. The migration
`packages/database/prisma/migrations/20260715090000_enforce_audit_entry_immutability/`
installs database triggers that reject updates and deletes of audit rows.

This protection depends on the migration being applied and on a trusted database
administrator. It does not prevent `TRUNCATE`, trigger removal, privileged
database replacement, backup modification, incomplete application coverage, or
changes outside the reviewed deployment. The audit table is therefore not a
cryptographically tamper-evident record. Its immutability also means a future
pseudonymization design must reconcile audit history with data-lifecycle needs.

## Webhooks and outbound requests

When an endpoint is created, its signing secret is returned once and stored in
an AES-256-GCM envelope. `WEBHOOK_SECRET_ENCRYPTION_KEY` supplies the key, and
the endpoint ID is authenticated as additional data. A missing or invalid key
stops API startup. Decryption or configuration failures stop delivery to that
endpoint instead of sending an unsigned request. Administrators can deactivate an
endpoint and replace its secret; both are audited, never with the secret.

Targets must use a supported protocol and may not contain embedded credentials.
Local and private addresses are rejected by default. Enabling
`WEBHOOK_ALLOW_PRIVATE_TARGETS=true` only relaxes registration checks; every
delivery still resolves the target and refuses non-public addresses, so private
receivers cannot be reached. IPv6 targets must be global unicast addresses;
ranges that wrap an IPv4 address (mapped, NAT64, 6to4, Teredo) are refused. The
request goes to the address that was checked, without a proxy: `HTTP_PROXY` and
`HTTPS_PROXY` have no effect on webhooks. DNS and egress policy remain part of
the deployment.

Redirects are not followed, because the next host would receive the event and its
signature without being registered. Such a delivery fails with "Webhook receiver
redirected; register the final URL". `WEBHOOK_REQUEST_TIMEOUT_MS` is one deadline
for name lookup, request and response.

Follow [the operations procedure](OPERATIONS.md) when rotating webhook keys.

## Machine integrations and exports

Terminal and HR clients authenticate with shared tokens. Those tokens do not
establish device identity, badge-holder identity, physical security, or a token
rotation process; the deployment must provide those controls. Import validation
limits the data accepted by the application but does not make an external source
trusted.

Whoever holds `TERMINAL_GATEWAY_TOKEN` can create bookings for any employee at a
registered terminal. Every batch is stored and audited as
`system:terminal-gateway`. Its answer names the records that were not imported,
but not which people are sick or travelling.

Whoever holds `HR_IMPORT_TOKEN`, or can edit the source it reads, can create
people, change names, e-mail addresses, units,
supervisors and future appointment terms, and set end dates. By default the
import cannot give or take away the HR, payroll, administrator, data-protection
or works-council role; `HR_IMPORT_ASSIGNABLE_ROLES` widens or narrows that list.
Every person whose stored values change gets an audit entry with the old and new
values.

Payroll exports use role checks and create audit records. Their storage,
delivery, downstream access, retention, and provider acceptance remain outside
cueq.

## Private documents

Configured document storage encrypts PDF, PNG, and JPEG objects with AES keys
supplied outside the repository. Uploads are limited to 10 MiB and the declared
MIME type is checked against the file signature. Acknowledgements record the
document version, actor, and time; they are not digital signatures. Retention
dates are metadata and do not delete files. A document can be withdrawn, which
hides it from everyone without `documents.manage`, but neither its row nor its
objects can be erased through the application. Checksum and authentication-tag
failures are audited as `DOCUMENT_INTEGRITY_FAILED`.

Back up the database, encrypted objects, and encryption keys through separate
protected channels. Keep every key still referenced by an object. The repository
can verify database and object consistency, but key custody and restoration stay
with the operator.

## Deployment checklist

Before handling real data, the deployment owner should review:

- trusted HTTPS for the web app, API, identity provider, and HR provider;
- explicit CORS origins and restricted network egress;
- least-privilege database accounts and encrypted database and backup storage;
- secret storage, rotation, and deprovisioning;
- protected logs and exports;
- backup restoration and recovery objectives;
- identity role mapping and access reviews;
- retention, access, erasure, and incident procedures; and
- independent authorization, privacy, and accessibility testing.

These controls depend on the target environment and are not supplied or verified
by this repository.
