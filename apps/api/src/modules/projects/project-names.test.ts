import { describe, expect, it, vi } from 'vitest';
import { withProjectNames } from './project-names.js';

describe('withProjectNames', () => {
  it('names the manager, unit and parent whose ids the answer carries', async () => {
    const client = {
      person: {
        findMany: vi.fn().mockResolvedValue([{ id: 'm', firstName: 'Ada', lastName: 'Byron' }]),
      },
      organizationUnit: { findMany: vi.fn().mockResolvedValue([{ id: 'u', name: 'Physik' }]) },
      project: { findMany: vi.fn().mockResolvedValue([{ id: 'p', code: 'A-1', name: 'Alpha' }]) },
    };
    const base = { managerId: 'm', organizationUnitId: 'u' };
    const [child, root] = await withProjectNames(client as never, [
      { ...base, parentId: 'p' },
      { ...base, parentId: null },
    ]);
    expect(child).toMatchObject({
      managerName: 'Ada Byron',
      organizationUnitName: 'Physik',
      parentName: 'A-1 Alpha',
    });
    expect(root?.parentName).toBeNull();
    expect(client.project.findMany.mock.calls[0]?.[0].where).toEqual({ id: { in: ['p'] } });
  });
});
