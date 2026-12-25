# Product features

This page is a contributor's map of the behavior implemented in cueq. For exact
request and response shapes, use the generated OpenAPI snapshot at
`contracts/openapi/openapi.json` and the Zod schemas in `packages/contracts`.

## Access model

The source defines employee, team lead, shift planner, HR, payroll,
administrator, data-protection, and works-council roles. Controllers use these
roles as a first access check. Services then apply the relevant ownership,
organization, workflow assignment, closing state, and HR capability rules.

The web client adapts its navigation to the current role. It is not an
authorization boundary; the API checks every request.

## Time, attendance, and absence

The attendance module records a person's bookings, enforces source and closing
restrictions, and supplies daily dashboard data. Pure calculations under
`packages/domain/src/time-engine` evaluate breaks, rest, daily and weekly hours,
and surcharge categories against the versioned rules in
`packages/policy`.

The monthly closing evaluates these rules for everyone; surcharges are not part
of it. Surcharge evaluation reports minutes and
percentage rates. It does not calculate money for payroll. The included policies
are reviewable reference data rather than a legal assessment for a particular
employer or employee.

No booking, correction, call-out or terminal record may name a time after
tomorrow. A terminal record beyond that is reported as `IN_THE_FUTURE` and the
rest of the batch is imported.

### How working time is judged

- **Work period.** The work of one person, across all appointments, is grouped
  into work periods. A period belongs to the Berlin date on which it starts, so a
  night shift is one shift. A gap under 4 hours continues the period as long as it
  spans at most 24 hours. A longer gap below the minimum rest continues it only
  if everything up to the next such gap still fits into 24 hours minus the
  minimum rest (a split shift). Any other gap below the minimum rest is a rest
  violation, and it does not count as a break of the shift after it.
- **Breaks.** Every gap of at least 15 minutes inside a period is a break,
  whether it was booked as `PAUSE` or taken by clocking out. Shorter gaps are
  neither break nor working time. More than 6 hours of work without a break is a
  violation even when the breaks add up.
- **Limits.** Rest and breaks are compared to the second. For maximum hours only
  full minutes count, so 10 hours and 20 seconds are 10 hours.
- **Weeks.** Work is added up per ISO week in Berlin time. More than 60 hours is
  a violation, more than 48 hours a warning.
- **Average.** Closing warns when a person's average over the 24 weeks before the
  end of the period exceeds 48 hours. Public holidays and approved absences are
  taken out of the average; `COMP_TIME` and `FLEX_DAY` are not, because they
  balance long weeks. People with less than 24 weeks of bookings are treated as
  if they had not worked before.
- **On-call deployments.** Between two shifts one uninterrupted minimum rest is
  owed: before, between or after the deployments. Closing, roster planning and the
  rest check on the on-call page follow the same rule.
- **Working time.** `WORK`, `DEPLOYMENT`, `HOME_OFFICE`, `TRAINING` and `ERRAND`
  count everywhere: in accounts, rules, roster comparison and the week page.
  `ON_CALL` and `TRAVEL` do not.
- **Month edges.** Seven days before and after a closing month are read, but a
  result belongs to one month: the date on which its work period starts, for a
  rest the date of the later start, and for a week the month that holds most of
  its days (its Thursday).
- **Units.** A unit's checklist shows and counts a result only when one of the
  bookings behind it belongs to the unit. If another unit's work is involved too,
  only the rule and the date are shown.
- **Exempt appointments.** Terms that record no time are left out of missing
  bookings, uncovered days, gaps, rule checks and the roster comparison.
- **Versions.** Rules and limits are those in force on the first day of the
  closing period. HR sets the daily maximum and the minimum rest from the first of
  a month, but not for a month that is in review or closed. These two settings
  apply to closing and roster planning; on-call checks use the policy catalog.

### Closing checklist

Looking at a checklist locks nothing and sends nothing. Approval computes it
again under the closing lock; a `violation.detected` event goes out only when
approval is refused or the automatic cut-off finds errors. Appointments without
a planned target are not reported as missing bookings. Planned days before today
without booking or approved absence are a warning. An open booking blocks the
month in which it started and is a warning afterwards. Appointments that cannot
be planned are listed under missing time accounts. Each item lists 20 findings;
`GET /v1/closing-periods/{id}/checklist/{code}/findings` returns all of them.

### Legal readings to confirm and what cueq does not check

HR or legal counsel must confirm the following readings before cueq is used for
real decisions:

- ArbZG §3 and §5: the individual working day lasts 24 hours from the start of
  the shift, and gaps up to the 4-hour product limit interrupt a shift instead of
  ending it.
- ArbZG §3: the reference period is 24 weeks. TV-L §6(2) may allow up to a year.
- ArbZG §5 and §7: a rest under 11 hours or a day over 10 hours needs a legal
  basis. cueq asks for it and stores it in the audit entry, but does not check it.
  It accepts no rest under 9 hours and no day over 12 hours.
- On-call duty: only the rest after a deployment is judged. A full minimum rest
  between the previous work and the call-out counts as sufficient; HR has to
  confirm this reading, and whether a collective agreement under ArbZG §7(2)
  no. 1 applies.
- TV-L §8(1): night 20 % from 21:00 to 06:00, Saturday 20 % from 13:00 to 21:00
  outside shift work, Sunday 25 %, 24 and 31 December 35 % from 06:00, holiday
  35 % with time off in lieu (135 % without). Night work is paid on top; of the
  others only the highest applies. Payroll decides on the holiday compensation.
- TV-L §6(11): travel time counts only in part, so `TRAVEL` bookings are not
  counted at all and need manual treatment.

cueq does not check:

- Sunday and holiday work and the replacement rest day (ArbZG §9 to §11)
- the 8-hour limit for night workers with its shorter average (ArbZG §6(2))
- compensation for shortened rests (ArbZG §5(2))
- young workers (JArbSchG)
- pregnant and breastfeeding staff (MuSchG)
- time off on 24 and 31 December (TV-L §6(3))

The absence module handles requests, cancellation, balances, carry-over,
adjustments, and a role-aware team calendar. Working-day calculations use
weekday rules, configured work-time models, and the curated North
Rhine-Westphalia holiday calendar. Personal calendars outside that model and
electronic sickness-certificate integration are not implemented.

### Leave balance

A balance shows used, planned (approved and after the as-of date), requested and
available days, where available is what remains less planned and requested leave.
`GET /v1/leave-balance/me` serves the employee; `GET /v1/leave-balance` serves HR
and the team lead of the person's current unit. `GET /v1/leave-balance/preview`
shows what a date range would cost. The balance never blocks a request.

HR or legal counsel must confirm these readings:

- Carried-over leave lapses on the deadline of the rule. cueq does not record
  whether the employer asked the person to take it. Since ECJ C-684/16 and BAG
  9 AZR 423/16, statutory leave lapses only after such a notice, and after long
  sickness only 15 months after the leave year. cueq shows the lapsed days as
  `forfeited`; HR has to correct them with an adjustment.
- The second TV-L §26(2)(a) deadline (31 May after sickness or for operational
  reasons) is not modelled; HR grants it with an adjustment.
- A leaver gets a twelfth per full month, also in the second half of a year. The
  statutory minimum of BUrlG §5, which TV-L leaves untouched, can be higher.
- Entitlement counts working days per week for every employment group, including
  groups outside TV-L.
- Overdrawn leave is charged to the next year.

Relevant source:

- `apps/api/src/modules/attendance`
- `apps/api/src/modules/absence`
- `packages/domain/src/time-engine`
- `packages/domain/src/absence`
- `packages/policy/src/rules`

## Rosters and on-call work

The scheduling module supports draft rosters, shifts, assignments, publication
checks, plan-versus-actual coverage, on-call rotations, and deployments.
`ShiftAssignment` is the persisted staffing relationship. Planning is manual;
there is no optimizer or automatic scheduling engine.

- **Periods.** A roster covers at most 93 days, and the periods of a unit do not
  overlap. A shift belongs to the roster in which it starts, so the last night may
  end after the period. A shift is at most 24 hours long.
- **Checks.** Assigning, moving, swapping and publishing refuse a person on
  approved leave, a rest below the minimum, and a working day above the daily
  maximum. The limits are those HR has set for the day of the shift. Breaks are
  not planned: the statutory break is taken off the planned time before it is
  compared with the daily maximum. Weekly limits are judged at closing only.
- **Publishing.** A roster without shifts cannot be published. Publication reports
  every assignment in the way at once, and tells the rostered people.
- **Changes after publication.** Planners change shifts that have not started,
  with a reason. The change is audited, the closing lock applies, and the people
  concerned are told. Whether short-notice changes need consent is left to the
  organisation.
- **Removing.** Drafts without booked time and rosters without shifts can be
  deleted. A draft that was never published can go although one of its months is
  locked.
- **Own shifts.** `GET /v1/rosters/mine` lists the caller's published shifts in a
  time range.
- **Swaps.** Only shifts that have not started and have no booked time can be
  swapped. The colleague who would take the shift accepts or declines before the
  planner can approve. The consent holds for the times accepted; a moved shift is
  put to the colleague again.
- **Plan versus actual.** A slot mismatches when fewer people worked it than
  planned; more people are reported separately. One booked minute counts for one
  shift only.

- **On-call rotations.** A person's rotations do not overlap, and none is
  planned over approved leave. Before it starts a rotation can be changed or
  withdrawn; afterwards it can only be ended earlier.
- **Deployments.** People record call-outs of their own on-call duty, leads and
  planners those of their unit, HR all. Recording one books its time as `DEPLOYMENT`. Work already
  booked inside it, in the same appointment, keeps its times and becomes
  deployment time instead; a partial overlap is refused. A later terminal punch
  inside it is reported as `COVERED_BY_DEPLOYMENT`. Those who may record a
  deployment may correct or remove it
  (`POST /v1/oncall/deployments/{id}/remove`) with a reason: its booking follows, and
  work that had become deployment time gets its time type back.
- **Rest after call-outs.** Assigning and publishing shifts require the minimum
  rest after a deployment, unless it was complete before the call-out, and after
  work that is already booked. Planners are told when a late record breaks the rest before a published shift.
  Roster, on-call check, and closing use one calculation. It covers the seven
  days before the shift and takes work from bookings as well as from shifts.
  Work booked after a call-out that is not on-call work counts as a shift, so the
  rest starts again.

The on-call rest check (`GET /v1/oncall/compliance`) uses the policy package and
also reads worked time. Physical terminal storage, badge
identity, and offline buffering belong to external devices or integrations.

Relevant source:

- `apps/api/src/modules/scheduling`
- `packages/domain/src/roster`
- `packages/contracts/src/schemas/roster.ts`
- `packages/contracts/src/schemas/oncall.ts`

## Workflows and monthly closing

Workflows persist their state, assignee, delegation, decision, and escalation
data. An hourly API job scans overdue work. A decision asks the feature that
owns the affected absence, booking, or roster to apply the result through an
application port.

- **Who decides.** The named supervisor decides leave, booking corrections and
  overtime, whatever their role; without one, a lead of the unit, then HR. After an
  escalation the earlier approver may still decide until somebody has. Whoever
  handed a request on has given it up.
- **Leave in a month under review.** HR can still approve leave that was requested
  before. The time account of the month is then out of date and has to be prepared
  again, and the lead's sign-off is due again. This ends with HR approval of the
  month; after an export only a post-close correction changes absences. A lead
  hands such a request to HR, or HR gets it when it escalates.

Monthly closing moves through preparation, lead review, HR review, lock,
correction, and export states. Writes that overlap a locked period fail unless
they use an authorized correction path. The software implements checklists and
separate review steps, but each organization must decide whether those steps are
sufficient for its own closing and payroll process.

Relevant source:

- `apps/api/src/modules/workflows`
- `apps/api/src/modules/closing`
- `packages/domain/src/workflow`
- `packages/domain/src/closing`

## Personnel and appointments

A person may hold several employment appointments. Effective terms attach an
appointment to its organization, work schedule, holiday calendar, policy, and
supervisor for a period of time. Personnel fields record whether cueq or an
external source owns the value. Revision checks prevent a profile change or
source import from silently overwriting concurrent work; mismatches remain
visible for review.

Explicit capability grants protect personnel, employment, reconciliation,
project, lifecycle, and document operations. A general application role or
membership in an organization unit is not enough. The
[university HR guide](../UNIVERSITY-HR.md) explains this model in more detail.

Relevant source:

- `apps/api/src/modules/people`
- `packages/contracts/src/schemas/personnel.ts`
- `packages/contracts/src/schemas/employment.ts`

## Projects, lifecycle, and documents

Projects have a hierarchy, memberships, time allocations, privacy-aware
summaries, CSV exports, and archival. Name, manager, cost data and budget can be
corrected while a project is open. A project with open subprojects cannot be
archived, and an archived project can be reopened unless its parent is archived.
An allocation divides an existing,
completed work booking; it never creates more attendance time. Membership must
cover the booking interval. Project reports cover whole months and hide every
range with a month that has fewer contributors than the configured privacy
threshold. The budget variance always uses the hours of the whole project, not
those of the requested months, and is withheld if any month of the project is
hidden. A report covers one project without its subprojects.

Lifecycle templates define versioned onboarding or offboarding tasks and their
dependencies. Instances snapshot the selected template version. Date-based
rules can create tasks and in-app notifications, but cannot run scripts,
provision accounts, or send email.

Private documents have versioned metadata, encrypted filesystem objects,
authorized downloads, acknowledgements, reminders, and upload recovery. An
acknowledgement confirms receipt of one version; it is not a signature. A
retention date does not delete content automatically.

Relevant source:

- `apps/api/src/modules/projects`
- `apps/api/src/modules/lifecycle`
- `apps/api/src/modules/documents`
- `packages/contracts/src/schemas/projects.ts`
- `packages/contracts/src/schemas/lifecycle.ts`
- `packages/contracts/src/schemas/documents.ts`
- `packages/database/src/document-storage.ts`

## Reports, exports, and audit

Reporting provides aggregate overtime, closing, audit, and compliance views,
plus restricted summaries and configurable report options. Group suppression
has a configurable minimum with an enforced floor of five people. Selected
restricted reads append audit entries. Individual performance rankings and
free-form SQL reports are not product features.

Closing produces authorized CSV and XML payroll artifacts. These are export
formats, not monetary payroll calculation or certification for a payroll
provider.

Audit entries cover selected sensitive reads and state changes. A database
trigger rejects row updates and deletes after its migration is applied. The
audit log is not hash-chained or externally witnessed, does not prevent
`TRUNCATE`, and does not claim to cover every possible state transition.

Relevant source:

- `apps/api/src/modules/reporting`
- `apps/api/src/modules/closing`
- `apps/api/src/modules/audit`
- `packages/database/prisma/migrations`

## Integrations

The integrations module accepts terminal heartbeats and batches, imports HR
records, administers webhook endpoints, and records delivery history. The terminal
gateway and HR imports use separate shared integration tokens; HR users and
administrators can also upload terminal batches. The HR import
imports every valid row, reports the others per person, and writes changes to
appointments as dated terms.

Webhook endpoint secrets are encrypted. Outbound targets reject private network
addresses by default. An administrator starts a finite dispatch;
the worker recovers existing jobs and starts new ones only if
`WEBHOOK_AUTO_DISPATCH_SECONDS` is set. The
repository does not include provider certification.

Relevant source:

- `apps/api/src/modules/integrations`
- `packages/database/scripts`

## Source and tests

Start with the source named above, then use the artifact that matches the
question:

- HTTP paths and payloads: `contracts/openapi/openapi.json`
- Runtime validation: `packages/contracts/src/schemas`
- Pure calculations: `packages/domain/src` and `packages/policy/src`
- Stored data: `packages/database/prisma/schema.prisma` and its migrations
- Localized pages: `apps/web/src/app/[locale]` and [Frontend](../FRONTEND.md)

Unit and contract tests cover rules, schemas, adapters, guards, services, and
selected composition paths. PostgreSQL integration coverage is narrower, and
the repository has no committed browser end-to-end suite. A real deployment
must separately test its database, identity provider, terminals, HR source,
payroll consumer, webhook receiver, browser accessibility, backups, and
operational controls. See [Testing](../TESTING.md),
[Operations](../OPERATIONS.md), and [Security](../SECURITY.md).
