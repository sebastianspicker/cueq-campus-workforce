'use client';

import {
  EmploymentGroupPageSchema,
  HolidayCalendarPageSchema,
  HrSourcePageSchema,
  LifecycleTemplatePageSchema,
  ProjectPageSchema,
  TaskGroupPageSchema,
  WorkTimeModelOptionPageSchema,
} from '@cueq/contracts';
import { ListPicker } from './list-picker';
import { OrganizationPicker } from './organization-picker';
import { PersonPicker } from './person-picker';

const PERSON_FIELDS = new Set([
  'personId',
  'relatedPersonId',
  'supervisorId',
  'managerId',
  'granteeId',
  'delegatorId',
  'delegateId',
]);

export interface ReferenceFieldProps {
  /** Last part of the field name; it decides what is chosen from. */
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  required: boolean;
  error: string | null;
}

const versioned = (entry: { name: string; version: number }) => `${entry.name} (${entry.version})`;

export function isReference(name: string): boolean {
  return (
    PERSON_FIELDS.has(name) ||
    [
      'organizationUnitId',
      'employmentGroupId',
      'holidayCalendarId',
      'projectId',
      'templateId',
      'groupId',
      'sourceSystemId',
      'workTimeModelId',
    ].includes(name)
  );
}

/** Lets people choose by name wherever the API expects an id. */
export function ReferenceField({ name, ...field }: ReferenceFieldProps) {
  if (PERSON_FIELDS.has(name)) return <PersonPicker {...field} />;
  switch (name) {
    case 'organizationUnitId':
      return <OrganizationPicker {...field} />;
    case 'employmentGroupId':
      return (
        <ListPicker
          {...field}
          path="/v1/employment/groups"
          schema={EmploymentGroupPageSchema}
          nameOf={versioned}
        />
      );
    case 'workTimeModelId':
      return (
        <ListPicker
          {...field}
          path="/v1/employment/work-time-models"
          schema={WorkTimeModelOptionPageSchema}
          nameOf={(model) => model.name}
        />
      );
    case 'holidayCalendarId':
      return (
        <ListPicker
          {...field}
          path="/v1/employment/calendars"
          schema={HolidayCalendarPageSchema}
          nameOf={versioned}
        />
      );
    case 'projectId':
      return (
        <ListPicker
          {...field}
          path="/v1/projects"
          schema={ProjectPageSchema}
          nameOf={(project) => `${project.code} ${project.name}`}
        />
      );
    case 'templateId':
      return (
        <ListPicker
          {...field}
          path="/v1/lifecycle/templates"
          schema={LifecycleTemplatePageSchema}
          nameOf={(template) => `${template.title} (${template.version})`}
        />
      );
    case 'groupId':
      return (
        <ListPicker
          {...field}
          path="/v1/lifecycle/groups"
          schema={TaskGroupPageSchema}
          nameOf={(group) => group.name}
        />
      );
    default:
      return (
        <ListPicker
          {...field}
          path="/v1/hr/sources"
          schema={HrSourcePageSchema}
          nameOf={(source) => source.name}
        />
      );
  }
}
