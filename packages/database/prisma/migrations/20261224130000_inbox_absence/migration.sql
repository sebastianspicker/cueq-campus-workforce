-- Inbox: a sickness that an employee records is announced too. No stored row is changed.
ALTER TABLE "inbox_notifications" DROP CONSTRAINT "inbox_resource_type";
ALTER TABLE "inbox_notifications" ADD CONSTRAINT "inbox_resource_type"
  CHECK ("resourceType" IN (
    'LifecycleTask', 'PersonnelDocument', 'WorkflowInstance', 'Roster', 'ShiftAssignment', 'Absence'
  ));
