import { describe, expect, it } from 'vitest';
import {
  hr,
  id,
  person,
  planner,
  rotationId,
  rotationRow,
  unit,
  world,
} from './__tests__/oncall-world.js';

const week = {
  personId: person,
  organizationUnitId: unit,
  startTime: '2099-03-01T00:00:00.000Z',
  endTime: '2099-03-08T00:00:00.000Z',
  rotationType: 'WEEKLY' as const,
};

const leave = {
  type: 'ANNUAL_LEAVE',
  assignmentId: id('appointment'),
  startDate: new Date('2099-03-04'),
  endDate: new Date('2099-03-04'),
};

describe('on-call rotations', () => {
  it('refuses a second rotation at the same time for the person', async () => {
    const f = world();
    f.db.onCallRotation.findFirst.mockResolvedValue({ id: 'other' });

    await expect(f.service.createOnCallRotation(hr, week)).rejects.toMatchObject({
      response: { code: 'ONCALL_ROTATION_OVERLAP' },
    });
    await expect(
      f.service.updateOnCallRotation(hr, rotationId, { endTime: '2099-03-09T00:00:00.000Z' }),
    ).rejects.toMatchObject({ response: { code: 'ONCALL_ROTATION_OVERLAP' } });
    expect(f.db.onCallRotation.create).not.toHaveBeenCalled();
    expect(f.db.onCallRotation.update).not.toHaveBeenCalled();
  });

  it('refuses a rotation over approved leave, but not ending one early', async () => {
    const f = world();
    f.db.absence.findMany.mockResolvedValue([leave]);

    await expect(f.service.createOnCallRotation(hr, week)).rejects.toMatchObject({
      response: { code: 'ONCALL_ABSENCE_CONFLICT' },
    });
    await expect(
      f.service.updateOnCallRotation(hr, rotationId, { endTime: '2099-03-06T00:00:00.000Z' }),
    ).resolves.toMatchObject({ id: rotationId });
  });

  it('keeps planners to their own unit', async () => {
    const f = world();

    await expect(
      f.service.createOnCallRotation(planner, { ...week, organizationUnitId: id('other') }),
    ).rejects.toThrow('own unit');
    f.db.onCallRotation.findUnique.mockResolvedValue({
      ...rotationRow(week.startTime, week.endTime),
      organizationUnitId: id('other'),
    });
    await expect(f.service.deleteOnCallRotation(planner, rotationId)).rejects.toThrow('own unit');
    expect(f.db.onCallRotation.delete).not.toHaveBeenCalled();
  });

  it('withdraws a rotation that has not started, with an audit entry', async () => {
    const f = world();

    await expect(f.service.deleteOnCallRotation(planner, rotationId)).resolves.toMatchObject({
      id: rotationId,
    });
    expect(f.db.onCallRotation.delete).toHaveBeenCalledWith({ where: { id: rotationId } });
    expect(f.auditActions()).toEqual(['ONCALL_ROTATION_DELETED']);
  });

  it('only ends a started rotation early', async () => {
    const f = world(rotationRow('2020-01-01T00:00:00Z', '2099-03-08T00:00:00Z'));

    await expect(f.service.deleteOnCallRotation(hr, rotationId)).rejects.toMatchObject({
      response: { code: 'ONCALL_ROTATION_STARTED' },
    });
    for (const change of [
      { startTime: '2020-02-01T00:00:00.000Z' },
      { endTime: '2099-03-09T00:00:00.000Z' },
      { endTime: '2021-01-01T00:00:00.000Z' },
    ]) {
      await expect(f.service.updateOnCallRotation(hr, rotationId, change)).rejects.toMatchObject({
        response: { code: 'ONCALL_ROTATION_STARTED' },
      });
    }
    await expect(
      f.service.updateOnCallRotation(hr, rotationId, { endTime: '2098-01-01T00:00:00.000Z' }),
    ).resolves.toMatchObject({ endTime: new Date('2098-01-01T00:00:00.000Z') });
  });
});
