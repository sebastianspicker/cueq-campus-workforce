import { describe, expect, it, vi } from 'vitest';
import { withResponsibleNames } from './responsible-names.js';

describe('withResponsibleNames', () => {
  it('names the person or group each task is assigned to', async () => {
    const client = {
      person: {
        findMany: vi.fn().mockResolvedValue([{ id: 'p', firstName: 'Ada', lastName: 'Byron' }]),
      },
      taskGroup: { findMany: vi.fn().mockResolvedValue([{ id: 'g', name: 'IT' }]) },
    };
    const tasks = await withResponsibleNames(client as never, [
      { responsiblePersonId: 'p', responsibleGroupId: null },
      { responsiblePersonId: null, responsibleGroupId: 'g' },
    ]);
    expect(tasks.map((task) => task.responsibleName)).toEqual(['Ada Byron', 'IT']);
    expect(client.person.findMany.mock.calls[0]?.[0].where).toEqual({ id: { in: ['p'] } });
  });
});
