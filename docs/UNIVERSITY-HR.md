# University HR model

cueq was designed around workforce processes at a German university. Its
reference policies, North Rhine-Westphalia holiday calendar, terminology, and
governance roles reflect that origin. Another organization can adapt the
workflows, but must review those assumptions before using them.

A person is the identity used to sign in. Employment is represented separately
as one or more appointments, each with its own organization, schedule, policy,
calendar, and supervisor terms. HR data is protected by explicit capability
grants; an application role such as employee, team lead, or administrator does
not by itself grant access to personnel records. Administrators manage grants but
cannot grant or extend a right for themselves; two administrators can still grant
rights to each other, so review the `CAPABILITY_GRANTED` audit entries.

Reading somebody else's profile, relationships, change requests, outbound changes,
appointments and terms, documents, absences, or bookings and absences in a closing
writes a `PERSONNEL_RECORD_READ` audit entry with the reader, the person,
and the part that was read, at most once per 15 minutes for each combination.
The directory, which holds no contact data, is not logged.

## Appointments and time accounts

The appointment selector applies to the current browser tab. Changing it clears
appointment-scoped data so that an older response is not shown in the new
context. Commands normally include an appointment ID. The API infers one only
when exactly one eligible appointment covers the requested interval; callers
must split an interval that crosses incompatible terms.

Effective terms record the appointment's organization, supervisor, work
schedule, employment group, holiday calendar, policy references, and whether
time is recorded. The terms of an appointment cover it without a gap: the first
one starts with the appointment, the last one ends with it, and a new term starts
on or before the day the last one ends. For a temporary change, enter the term
that follows it as well. Nobody can change their own contract data.

Records after the start of a new term stay as they are. If working days or
holidays change, the days of later leave are counted again, and leave requests
that are still open go to the new supervisor. The answer lists the leave whose
days changed and the shifts and on-call rotations that remain in the old unit.
Leave, time accounts, shifts, and rotations that cross the first day of the new
term have to be split or shortened first. If the unit changes, the answer and the audit
entry also list the person's grants beyond their own data that are still active;
revoke those that belonged to the old post.

To record that somebody leaves or stays longer, set, move, or remove the end date
of the appointment. The last term follows it, and planned terms after the new end
are removed; the audit entry keeps their content. The date may lie in the past as
long as no closed period changes and no record lies after it. A time account that
reaches beyond it has to be split at the last day so that the remainder is empty.

The migration from the older person-only model creates one identifiable legacy
appointment per person and leaves unknown dates unknown. It does not rewrite past audit entries or export payloads. Version 2
closing exports include appointment identifiers.

Appointments brought over at go-live can carry an opening balance and opening
leave. `POST /v1/employment/assignments/{id}/opening-values` sets or corrects
them with a reason until a month of the appointment has been approved or
exported.

Balances and approvals belong to an appointment. Rest and overlap checks still
consider every appointment held by the same person. Sickness and parental leave
apply to the person; all other absences to the appointment they were requested
for. A sickness entry is written for every appointment running in those days, for
the days it has terms for (a
post-close correction changes only the named one, and cancelling an entry does
not cancel its siblings). Parental leave is not copied: HR enters it for each
appointment it covers.

Work on a sick day, business trip or training is recorded. Under other approved
absences neither the web nor a terminal books work; take the day out of the
leave first. Approving leave or recording sickness never fails because of planned
work: the approver can list the shifts and on-call rotations
(`GET /v1/absences/:id/planning-conflicts`), planners and leads of the unit are
told about published shifts, and the roster marks the assignment. Roster coverage counts
distinct people, including eligible people without an assigned shift.

HR staff and administrators prepare time accounts from a closing period that is
open or in review.
Preparation creates missing segments at effective-term boundaries and
recalculates compatible segments while preserving approved overtime. A new
segment receives the overtime that was approved before it existed. The week
page shows the sum of all stored accounts whose period has ended, with the date
it reaches; opening the page does not recalculate anything. Run preparation
again after attendance changes and before closing review.

Who gets an account, a closing check, and a payroll row is decided by the term:
every appointment that records time, whatever the application role. Set
`recordsTime` to false for people exempt from time recording. They get no
account, so no balance warning and no row that would tell payroll they worked
nothing. Rosters and overtime reports still count employees and shift planners
only.

A running term is exempted with `POST /v1/employment/terms/{id}/exempt-from-recording`
and a reason, unless a closed month already has an account for it; then, and to
start recording, a new term is needed. After an update from a version that
recorded by role, exempt leads, professors and others who do not record before
the first closing.

Preparation also discards stored accounts of the month that no appointment has
any more, for example after an end date or an exemption. Accounts with approved
or requested overtime stay; the checklist lists them, and they are not exported.
To clear the way for an end date, HR discards a prepared account of a month that
is not locked with `POST /v1/time-accounts/{id}/discard` and a reason.

Recorded hours come from completed `WORK`, `DEPLOYMENT`, `HOME_OFFICE`,
`TRAINING` and `ERRAND` bookings; `TRAVEL` is not counted. Target hours come from
the appointment's schedule and holiday calendar. An approved absence removes the
target of its days, except `COMP_TIME` and `FLEX_DAY`: those are paid for with
saved hours, so the balance goes down. A day of sickness owes what was worked on
it before going home, at most its target, so such a day counts as fulfilled (HR
should confirm this rule). Missing schedule or term coverage prevents
preparation, closing, and export for the affected appointment population.

From January 2027 a month runs from Berlin midnight to Berlin midnight, so a
night shift over the month end is split like the calendar day. Earlier months
keep their UTC edges, because they are recalculated whenever they are checked
and must stay as exported. January 2027 starts at UTC midnight for the same
reason. Stored period bounds are still written as UTC dates.

An existing time-account partition can be replaced through the HR account API.
The request names the person and appointment, supplies contiguous replacement
intervals with exact hour values, gives a reason, and includes the current
revision timestamp. The replacement must preserve total target, actual,
balance, and approved-overtime hours. The first segment keeps the original
account ID. Pending overtime workflows must be resolved first, and closed
periods must be reopened before changing their accounts.

## Payroll export

An export writes one row per account of the checked plan. Format 3 (`CSV_V3`,
the default, or `XML_V3`) names the person by `personId` and by `externalId`, the
personnel number, which is empty when HR has not entered one, and lists approved
`overtimeHours`. Format 2 can still be requested. Stored files never change.
Months exported before an update can be downloaded as they are; a new file for
them needs a post-close correction if the accounts no longer match.

The export call answers with the run, format, checksum, and row count; every
repeat is audited. Payroll users list exported months, their files, the revision
of each, and which are current with `GET /v1/closing-periods/exports`, and
download them per run. The export carries no absences.

Anyone with a `personnel.manage` grant of any scope can list employment groups
and holiday calendars; creating them needs a `GLOBAL` grant. So does a second
appointment in a unit for a person who so far works only outside it.

## Personnel data and source ownership

The personnel workspace shows a directory, organization structure, appointment
history, and profile fields with provenance. Employees can submit
revision-checked profile changes. The directory
search needs every word in the first or last name. A relationship between two
people is ended with a date; a second one of the same kind for the same time is
refused. A different authorized person reviews the
request.

For a cueq-owned field, approval updates the profile and any related identity
record in one transaction. A change to an externally owned field waits for the
source system: the outbound queue records the request, a matching import applies
and acknowledges it, and a different imported value becomes a visible conflict.
An import that still carries the old value leaves the request pending. The
outbound queue lists pending changes unless another `status` is asked for.

Each registered source has a fixed ownership profile, and only one source can own a
field; registering a second claim is refused. A requested change of a source-owned
field waits for that source even when the person has no value for it yet. JSON and CSV
reconciliation check the source identity and row revisions, then apply the
batch atomically. A rejected batch lists every conflicting record with its
external id and the stored revision, and `GET /v1/hr/sources/{id}/records` returns
the stored revisions for a connector that lost its own. They cannot overwrite cueq-owned fields. The
staff import creates missing appointments and writes changes to existing ones as
new dated terms from its `changeDate`; see [Operations](OPERATIONS.md#import-hr-and-terminal-data).

## Projects and recorded effort

Projects may have subprojects, cost-centre and funding references, managers,
appointment-based memberships, and optional hour budgets. An employee can
allocate an ended work booking from the selected appointment. Membership must
cover the booking interval, and allocations across projects cannot exceed the
booking's whole-minute duration. Allocation does not add attendance credit.

Unallocated work remains visible. Releasing an allocation records zero minutes
and keeps the record and audit history. Release allocations before correcting
the source booking's interval or category. Archived projects reject new effort
but keep historical reads and reports. A self-service capability may preserve
access to project history after membership ends; it does not waive the
membership check for new allocations.

Project summaries and CSV exports hide groups smaller than the configured
minimum of five distinct people. Multiple appointments for one person do not
increase that count.

HR and administrators add, rename and switch off time types
(`POST /v1/time-types`, `PATCH /v1/time-types/:id`). Code and category cannot be
changed and types are not deleted; create another type when its meaning changes.
A switched-off type takes no new bookings; old bookings and their corrections
keep it. `WORK` and `DEPLOYMENT` stay switched on.

## Onboarding, offboarding, and the inbox

Lifecycle administrators create versioned onboarding and offboarding
templates. A template contains up to 100 tasks assigned to named people, the
subject employee, or responsible groups. Tasks can have due-date offsets and
dependencies. Activation checks the dependency graph and freezes that version.
Activation also checks that the named people and groups exist. Each lifecycle
instance snapshots the template and its task definitions, and a repeated
activation event reuses the same instance.

A new version leaves older versions and their automation rules active unless the
activation request asks to retire them. A retired template starts nothing new and
its rules are switched off; running instances continue. Members can be added to
and removed from a responsible group at any time, and its open tasks follow the
current members. An instance that is no longer needed can be cancelled with a
reason: its tasks leave inboxes and reminders, and their history stays.

Completing or reopening a task records the actor, reason, and time. A blocked
task cannot be completed, and a prerequisite cannot be reopened after a
dependent task is complete. Task history is append-only. Whoever is responsible
for a task, directly or through a group, can see, complete, and reopen it without
a grant while one of their appointments is running. The task shows the name of the
person it concerns, so check assignments and group members. The rights
`tasks.read` and `tasks.complete` have no further effect. Lifecycle managers can
administer the instances within their scope. An instance names the responsible
people who cannot see their task because no appointment of theirs is running.

Automation responds to appointment start, appointment end, and explicit date
events. Rules use bounded offsets and allowlisted employment-group or source
conditions. Appointment start and end mean joining and leaving the university:
nothing starts while another appointment of the same person continues with a gap
of at most 31 days. If a rule applies to several appointments of a person that
begin or end on the same day, only one of them starts a checklist. A rule can set
another gap or react to every appointment; a rule for a fixed date starts once per
appointment. If the person stays after all, the checklist that was started for the
old date is cancelled. The same happens when the date moves, unless the rule is
switched off, because it would not start a new one. Rules can be switched off and on, act with the rights of
whoever switched them on last, and show the code of their latest failure. They
create template tasks and generic in-app notifications. They
cannot execute scripts or SQL, provision accounts, make employment decisions,
or send email. Retries use stable event and notification keys.

## Private documents

The document workspace provides metadata, version history, authorized
downloads, and acknowledgements for a specific version. Metadata and file
content use the same access checks. An acknowledgement records receipt; it is
not a signature.

Uploads are limited to 10 MiB and to PDF, PNG, and JPEG files whose signatures
match their declared type. Encrypted objects live outside public assets. The
deployment supplies the private storage directory and encryption key ring; the
repository contains no built-in encryption keys. Durable staging records allow
recovery to distinguish an abandoned object from a committed version after an
interrupted upload.

Document rights follow the person, not the unit at the time of filing: an
organization grant applies to the units of the person's current terms. Before the
first day and after the last one, the unit of the next future term counts, or
else of the last ended one, both for filing a document and for reading it. An appointment
without any term is refused with `ASSIGNMENT_WITHOUT_TERMS`.

Users with `documents.manage` can correct the title and the two dates
(`PATCH /v1/documents/{id}`), withdraw a document with a reason
(`POST /v1/documents/{id}/withdraw`), list documents whose retention date has
passed (`GET /v1/documents/retention-due`), and see whether the person concerned
acknowledged a version. A withdrawn document is hidden from everyone without
`documents.manage`, and accepts no further versions or acknowledgements.
Withdrawal cannot be undone and deletes nothing. There is no erasure function.

Expiry reminders appear only in the authorization-filtered inbox. They go to the
person concerned and to whoever filed the document, as long as that user still
manages it, and are checked hourly. A retention date does not automatically
delete the document. Configuration and recovery are described in [Configuration](CONFIGURATION.md) and
[Operations](OPERATIONS.md#recover-private-document-uploads).

## Provenance and limits

The scope also draws on Personio's public descriptions of
[digital personnel files and employee self-service](https://www.personio.de/funktionen/digitale-personalakte/),
[additional reporting relationships](https://support.personio.de/hc/en-us/articles/23599397956893-Summary-of-supervisors-and-employee-relationships),
[project time tracking](https://support.personio.de/hc/en-us/articles/360001981757-Set-up-project-based-time-tracking),
and [onboarding and offboarding templates](https://support.personio.de/hc/en-us/articles/115002529589-Create-onboarding-and-offboarding-workflows).
These references informed the feature set. They do not create a runtime
dependency or define an integration contract.

The repository's tests cover local rules and contracts. An adopting university
must still approve its policies and source ownership, configure providers, and
test migrations, concurrent workers, restoration, and browser journeys with
synthetic data in its target environment. Recruiting, performance scoring,
monetary payroll, location tracking, signing-provider integration, and provider
certification are outside this HR model.
