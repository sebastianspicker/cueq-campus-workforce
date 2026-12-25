import { expect, it, vi } from 'vitest';
import { reportingWrites } from './use-waiting';

const schema = { parse: (value: unknown) => value };

it('reports what changed something, but no reading and no failed change', async () => {
  const onWrite = vi.fn();
  const answers = reportingWrites(vi.fn().mockResolvedValue('ok'), onWrite);
  await expect(answers('/v1/a', schema)).resolves.toBe('ok');
  expect(onWrite).not.toHaveBeenCalled();
  await answers('/v1/a', schema, { method: 'POST' });
  expect(onWrite).toHaveBeenCalledTimes(1);

  const fails = reportingWrites(vi.fn().mockRejectedValue(new Error('refused')), onWrite);
  await expect(fails('/v1/a', schema, { method: 'POST' })).rejects.toThrow('refused');
  expect(onWrite).toHaveBeenCalledTimes(1);
});
