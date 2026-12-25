-- Adds columns, wider status lists and indexes. No stored value is changed or removed.

-- Closing: a reopened month stays open until HR starts the review again; HR can sign for a missing lead.
ALTER TABLE "closing_periods" ADD COLUMN "reopenedAt" TIMESTAMP(3);
ALTER TABLE "closing_periods" ADD COLUMN "leadApprovalOverrideReason" TEXT;

-- Appointments: whether time is recorded, and what was brought along when cueq was introduced.
ALTER TABLE "employment_terms" ADD COLUMN "recordsTime" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "employment_assignments" ADD COLUMN "openingBalanceHours" DECIMAL(10, 2);
ALTER TABLE "employment_assignments" ADD COLUMN "openingLeaveYear" INTEGER;
ALTER TABLE "employment_assignments" ADD COLUMN "openingLeaveDays" DECIMAL(10, 2);
ALTER TABLE "employment_assignments" ADD CONSTRAINT "employment_opening_leave"
  CHECK (("openingLeaveYear" IS NULL) = ("openingLeaveDays" IS NULL));

-- Requests: the person a request is about, who must never decide it.
ALTER TABLE "workflow_instances" ADD COLUMN "subjectPersonId" TEXT;
UPDATE "workflow_instances" AS w
SET "subjectPersonId" = a."personId"
FROM "employment_assignments" AS a
WHERE a."id" = w."assignmentId";
ALTER TABLE "workflow_instances" ADD CONSTRAINT "workflow_instances_subjectPersonId_fkey"
  FOREIGN KEY ("subjectPersonId") REFERENCES "persons" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "workflow_instances_subjectPersonId_status_idx"
  ON "workflow_instances" ("subjectPersonId", "status");
CREATE INDEX "workflow_instances_createdAt_id_idx" ON "workflow_instances" ("createdAt", "id");

-- Holidays: years without stored dates are computed for this region.
ALTER TABLE "holiday_calendars" ADD COLUMN "region" TEXT;
UPDATE "holiday_calendars" SET "region" = 'DE-NW' WHERE "code" = 'LEGACY_NRW_2026';
ALTER TABLE "holiday_calendars" ADD CONSTRAINT "holiday_calendar_region"
  CHECK ("region" IS NULL OR "region" = 'DE-NW');

-- Lifecycle: templates can be retired, instances cancelled, and a failing rule says why.
ALTER TABLE "lifecycle_templates" DROP CONSTRAINT "lifecycle_template_status";
ALTER TABLE "lifecycle_templates" ADD CONSTRAINT "lifecycle_template_status"
  CHECK ("status" IN ('DRAFT', 'ACTIVE', 'RETIRED'));
ALTER TABLE "lifecycle_instances" DROP CONSTRAINT "lifecycle_instance_status";
ALTER TABLE "lifecycle_instances" ADD CONSTRAINT "lifecycle_instance_status"
  CHECK ("status" IN ('ACTIVE', 'COMPLETE', 'CANCELLED'));
ALTER TABLE "lifecycle_automation_rules" ADD COLUMN "lastFailureCode" TEXT;
ALTER TABLE "lifecycle_automation_rules" ADD COLUMN "lastFailedAt" TIMESTAMP(3);

-- Inbox: requests, rosters and shifts can notify people too.
ALTER TABLE "inbox_notifications" DROP CONSTRAINT "inbox_resource_type";
ALTER TABLE "inbox_notifications" ADD CONSTRAINT "inbox_resource_type"
  CHECK ("resourceType" IN (
    'LifecycleTask', 'PersonnelDocument', 'WorkflowInstance', 'Roster', 'ShiftAssignment'
  ));

-- Self-service rights every employee has for their own data. Empty until an administrator adds some.
CREATE TABLE "default_capabilities" (
  "capability" TEXT NOT NULL,
  "enabledById" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "default_capabilities_pkey" PRIMARY KEY ("capability"),
  CONSTRAINT "default_capabilities_enabledById_fkey"
    FOREIGN KEY ("enabledById") REFERENCES "persons" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- Documents: withdrawn instead of deleted.
ALTER TABLE "personnel_documents" ADD COLUMN "withdrawnAt" TIMESTAMP(3);
ALTER TABLE "personnel_documents" ADD COLUMN "withdrawnById" TEXT;
ALTER TABLE "personnel_documents" ADD COLUMN "withdrawnReason" TEXT;
CREATE INDEX "personnel_documents_expiresAt_idx" ON "personnel_documents" ("expiresAt");

-- Audit: marks what a job did in the name of the system.
ALTER TABLE "audit_entries" ADD COLUMN "automatic" BOOLEAN NOT NULL DEFAULT false;

-- Indexes for queries that sorted or scanned whole tables.
CREATE INDEX "audit_entries_action_timestamp_idx" ON "audit_entries" ("action", "timestamp");
CREATE INDEX "personnel_change_outbox_sourceSystemId_status_createdAt_id_idx"
  ON "personnel_change_outbox" ("sourceSystemId", "status", "createdAt", "id");
CREATE INDEX "webhook_deliveries_createdAt_id_idx" ON "webhook_deliveries" ("createdAt", "id");
CREATE INDEX "domain_event_outbox_createdAt_id_idx" ON "domain_event_outbox" ("createdAt", "id");

-- Names that Prisma expects, and one index the unique key already covers.
ALTER INDEX "workflow_policies_type_active_from_key" RENAME TO "workflow_policies_type_activeFrom_key";
ALTER INDEX "workflow_policies_type_active_to_idx" RENAME TO "workflow_policies_type_activeTo_idx";
DROP INDEX "webhook_deliveries_outboxEventId_endpointId_attempt_idx";

-- Checked for new and changed rows only, so existing rows cannot stop this migration.
ALTER TABLE "closing_periods" ADD CONSTRAINT "closing_periods_organizationUnitId_fkey"
  FOREIGN KEY ("organizationUnitId") REFERENCES "organization_units" ("id")
  ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
ALTER TABLE "bookings" ADD CONSTRAINT "booking_end_after_start"
  CHECK ("endTime" IS NULL OR "endTime" > "startTime") NOT VALID;
ALTER TABLE "absences" ADD CONSTRAINT "absence_end_not_before_start"
  CHECK ("endDate" >= "startDate") NOT VALID;
ALTER TABLE "shifts" ADD CONSTRAINT "shift_end_after_start"
  CHECK ("endTime" > "startTime") NOT VALID;
