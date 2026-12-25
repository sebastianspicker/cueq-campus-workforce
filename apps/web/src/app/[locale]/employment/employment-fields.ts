import { CreateEmploymentAssignmentSchema, CreateHolidayCalendarSchema } from '@cueq/contracts';
import type { NativeField } from '../../../shared/native-hr/native-payload';
import { exclusiveEnd } from '../../../shared/time/days';

const conditionFields: NativeField[] = [
  { key: 'organizationUnitId' },
  { key: 'supervisorId', nullable: true },
  { key: 'workTimeModelId', label: 'employmentWorkTimeModel', nullable: true },
  { key: 'weeklyHours', type: 'number' },
  { key: 'dailyTargetHours', type: 'number' },
  { key: 'workingDays', label: 'employmentWorkingDays', type: 'weekdays' },
  { key: 'employmentGroupId' },
  { key: 'holidayCalendarId' },
  {
    key: 'recordsTime',
    label: 'employmentRecordsTime',
    type: 'checkbox',
    options: ['true', 'false'],
    optional: true,
    hint: 'employmentRecordsTime',
  },
];
export const termFields: NativeField[] = [
  { key: 'effectiveFrom', type: 'date', utcInstant: true },
  {
    key: 'effectiveTo',
    label: 'employmentLastDay',
    type: 'date',
    exclusiveEnd: true,
    nullable: true,
    hint: 'employmentTermEnd',
  },
  ...conditionFields,
];
export const assignmentFields: NativeField[] = [
  { key: 'personId' },
  { key: 'label' },
  { key: 'sourceSystem', hint: 'employmentSource' },
  { key: 'externalAppointmentId', nullable: true },
  { key: 'employmentStartDate', type: 'date', utcInstant: true, hint: 'employmentStart' },
  { key: 'employmentEndDate', type: 'date', utcInstant: true, nullable: true },
  { key: 'openingBalanceHours', label: 'employmentOpeningHours', type: 'number', nullable: true },
  {
    key: 'openingLeaveYear',
    label: 'employmentOpeningYear',
    type: 'number',
    nullable: true,
    hint: 'employmentOpeningLeave',
  },
  { key: 'openingLeaveDays', label: 'employmentOpeningDays', type: 'number', nullable: true },
  ...conditionFields.map((field) => ({ ...field, key: `term.${field.key}` })),
];

/** The first term starts and ends with the appointment, so both days are asked once. */
export const AppointmentInput = {
  parse(input: unknown) {
    const value = input as {
      employmentStartDate: string;
      employmentEndDate: string | null;
      term: Record<string, unknown>;
    };
    return CreateEmploymentAssignmentSchema.parse({
      ...value,
      term: {
        policyReferences: {},
        ...value.term,
        effectiveFrom: value.employmentStartDate,
        effectiveTo: value.employmentEndDate
          ? exclusiveEnd(value.employmentEndDate.slice(0, 10))
          : null,
      },
    });
  },
};

export const calendarFields: NativeField[] = [
  { key: 'code' },
  { key: 'name' },
  { key: 'version', type: 'number' },
  { key: 'region', label: 'employmentRegion', options: ['DE-NW'], optional: true },
  { key: 'holidayDates', type: 'list', hint: 'employmentHolidays' },
];

/** Holidays may be typed the German way (24.12.2026) or as 2026-12-24. */
export function isoDay(text: string): string {
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/u.exec(text);
  if (!german) return text;
  const [, day = '', month = '', year = ''] = german;
  return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

export const CalendarInput = {
  parse(input: unknown) {
    const value = input as { holidayDates: string[] };
    return CreateHolidayCalendarSchema.parse({
      ...value,
      holidayDates: value.holidayDates.map(isoDay),
    });
  },
};
