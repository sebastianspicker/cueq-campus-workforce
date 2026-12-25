import { Role } from '@cueq/database';
import { describe, expect, it, vi } from 'vitest';
import { resolveAuthenticatedPerson } from './resolve-authenticated-person.js';

function prismaWith(role: Role, currentStaff: boolean) {
  const person = {
    id: 'p1',
    email: 'ada@example.test',
    role,
    organizationUnitId: 'unit-a',
    employmentAssignments: [],
  };
  return {
    person: {
      findUnique: vi.fn().mockResolvedValue(person),
      findFirst: vi.fn().mockResolvedValue(currentStaff ? { id: 'p1' } : null),
    },
  };
}
const bySubject = { subject: 'E1' };

describe('resolveAuthenticatedPerson', () => {
  it.each([bySubject, { ...bySubject, personId: 'p1' }])(
    'gives former staff the employee role',
    async (user) => {
      const prisma = prismaWith(Role.HR, false);
      await expect(resolveAuthenticatedPerson(prisma as never, user)).resolves.toMatchObject({
        id: 'p1',
        role: Role.EMPLOYEE,
      });
    },
  );

  it('keeps the role of current staff', async () => {
    const prisma = prismaWith(Role.HR, true);
    await expect(resolveAuthenticatedPerson(prisma as never, bySubject)).resolves.toMatchObject({
      role: Role.HR,
    });
  });

  it('needs no employment lookup for employees', async () => {
    const prisma = prismaWith(Role.EMPLOYEE, true);
    await resolveAuthenticatedPerson(prisma as never, bySubject);
    expect(prisma.person.findFirst).not.toHaveBeenCalled();
  });
});
