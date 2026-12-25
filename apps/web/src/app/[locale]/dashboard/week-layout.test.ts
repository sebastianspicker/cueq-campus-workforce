import { describe, expect, it } from 'vitest';
import {
  axisPercent,
  axisTicks,
  dayBlocks,
  dayGaps,
  hourAxis,
  workedHours,
  type WeekDay,
} from './week-layout';

const day = {
  date: '2026-03-12',
  dayStart: '2026-03-11T23:00:00.000Z',
  dayEnd: '2026-03-12T23:00:00.000Z',
};

function booking(id: string, startTime: string, endTime: string | null, timeTypeCategory = 'WORK') {
  return { id, startTime, endTime, timeTypeCategory };
}

function dayWith(...bookings: ReturnType<typeof booking>[]) {
  return { ...day, workedMilliseconds: 0, bookings } as unknown as WeekDay;
}

describe('week layout', () => {
  it('places bookings by the wall clock and shows the break between them', () => {
    const blocks = dayBlocks(
      dayWith(
        booking('a', '2026-03-12T07:00:00.000Z', '2026-03-12T11:00:00.000Z'),
        booking('b', '2026-03-12T11:35:00.000Z', null),
      ),
      '2026-03-12T13:00:00.000Z',
      'b',
    );
    expect(blocks.map(({ kind, from, to }) => [kind, from, Number(to.toFixed(2))])).toEqual([
      ['worked', 8, 12],
      ['running', 12 + 35 / 60, 14],
    ]);
    expect(dayGaps(blocks)).toMatchObject([{ minutes: 35 }]);
  });

  it('marks a forgotten end and leaves room for the next booking', () => {
    const blocks = dayBlocks(
      dayWith(
        booking('a', '2026-03-12T07:00:00.000Z', null),
        booking('b', '2026-03-12T09:00:00.000Z', '2026-03-12T10:00:00.000Z'),
      ),
      '2026-03-13T09:00:00.000Z',
      null,
    );
    expect(blocks[0]).toMatchObject({ kind: 'missing', from: 8, to: 10 });
    expect(dayGaps(blocks)).toEqual([]);
  });

  it('cuts a night shift at midnight and widens the axis for it', () => {
    const blocks = dayBlocks(
      dayWith(booking('a', '2026-03-12T21:00:00.000Z', '2026-03-13T05:00:00.000Z')),
      '2026-03-13T09:00:00.000Z',
      null,
    );
    expect(blocks[0]).toMatchObject({ from: 22, to: 24, endTime: null });
    const axis = hourAxis(blocks);
    expect(axis).toEqual({ from: 6, to: 24 });
    expect(axisPercent(15, axis)).toBe(50);
    expect(axisTicks(axis).at(-1)).toBe(24);
  });

  it('adds the minutes since the plan was loaded to a running booking only', () => {
    const running = dayWith(booking('a', '2026-03-12T07:00:00.000Z', null));
    const blocks = dayBlocks(running, '2026-03-12T08:30:00.000Z', 'a');
    expect(
      workedHours(running, blocks, '2026-03-12T08:00:00.000Z', '2026-03-12T08:30:00.000Z'),
    ).toBe(0.5);
    expect(workedHours(running, [], '2026-03-12T08:00:00.000Z', '2026-03-12T08:30:00.000Z')).toBe(
      0,
    );
  });
});
