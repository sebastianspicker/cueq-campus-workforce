import { Role } from '@cueq/database';
import { describe, expect, it } from 'vitest';
import { parseHrImportCsv, validateHrImportRows } from './hr-import-validation.js';

const baseRow = {
  externalId: 'employee-1',
  firstName: 'Test',
  lastName: 'Person',
  email: 'test@example.test',
  role: Role.EMPLOYEE,
  organizationUnit: 'Test Unit',
  workTimeModel: 'Default',
  weeklyHours: '40',
  dailyTargetHours: '8',
};

describe('HR import employment date validation', () => {
  it('parses optional CSV dates and preserves omitted dates as null', () => {
    const [parsed] = parseHrImportCsv(
      'externalId,firstName,lastName,email,employmentStartDate,employmentEndDate\n' +
        'employee-1,Test,Person,test@example.test,2026-09-08,',
    );
    const result = validateHrImportRows([parsed!]);

    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      employmentStartDate: '2026-09-08',
      employmentEndDate: undefined,
      parsedEmploymentStartDate: new Date('2026-09-08T00:00:00.000Z'),
      parsedEmploymentEndDate: null,
    });
  });

  it('trims identity cells so padded CSV values match stored people', () => {
    const [parsed] = parseHrImportCsv(
      'externalId,firstName,lastName,email\n employee-1 , Test , Person ,test@example.test \n',
    );

    expect(parsed).toMatchObject({
      externalId: 'employee-1',
      firstName: 'Test',
      lastName: 'Person',
      email: 'test@example.test',
    });
  });

  it.each(['2026-02-30', '2026-2-03', '2026-02-03T00:00:00Z'])(
    'rejects invalid or non-date-only start value %s',
    (employmentStartDate) => {
      const result = validateHrImportRows([{ ...baseRow, employmentStartDate }]);

      expect(result.rows).toEqual([]);
      expect(result.errors).toContain('Invalid employmentStartDate for externalId="employee-1".');
    },
  );

  it('rejects an end date before the inclusive start date', () => {
    const result = validateHrImportRows([
      { ...baseRow, employmentStartDate: '2026-09-08', employmentEndDate: '2026-09-07' },
    ]);

    expect(result.rows).toEqual([]);
    expect(result.errors).toContain(
      'employmentEndDate precedes employmentStartDate for externalId="employee-1".',
    );
  });

  it('validates a long acyclic supervisor chain and marks every path into a cycle', () => {
    const chain = Array.from({ length: 2_000 }, (_, index) => ({
      ...baseRow,
      externalId: `employee-${index}`,
      email: `employee-${index}@example.test`,
      supervisorExternalId: index === 0 ? undefined : `employee-${index - 1}`,
    }));
    expect(validateHrImportRows(chain).errors).toEqual([]);

    const cyclic = validateHrImportRows([
      { ...baseRow, externalId: 'a', email: 'a@example.test', supervisorExternalId: 'b' },
      { ...baseRow, externalId: 'b', email: 'b@example.test', supervisorExternalId: 'c' },
      { ...baseRow, externalId: 'c', email: 'c@example.test', supervisorExternalId: 'b' },
    ]);
    // Only the cycle itself loses its links; "a" merely reports to one of its members.
    expect(cyclic.errors).toEqual([
      'Supervisor cycle detected for externalId="b".',
      'Supervisor cycle detected for externalId="c".',
    ]);
  });
});

describe('HR import absent columns and shared models', () => {
  it('leaves absent columns undefined instead of defaulting them', () => {
    const [parsed] = parseHrImportCsv(
      'externalId,firstName,lastName,email\nemployee-1,Test,Person,test@example.test',
    );

    expect(parsed).toMatchObject({
      role: undefined,
      organizationUnit: undefined,
      workTimeModel: undefined,
      weeklyHours: undefined,
      dailyTargetHours: undefined,
    });
    expect(validateHrImportRows([parsed!]).errors).toEqual([]);
  });

  it('refuses hours no week or day can hold', () => {
    const result = validateHrImportRows([
      { ...baseRow, weeklyHours: '169' },
      { ...baseRow, externalId: 'employee-2', email: 'two@example.test', dailyTargetHours: '25' },
    ]);

    expect(result.issues.map((issue) => issue.code)).toEqual(['INVALID_HOURS', 'INVALID_HOURS']);
  });
});
