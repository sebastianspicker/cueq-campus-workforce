import { describe, expect, it, vi } from 'vitest';
import { useWeek } from './use-week';

const state = vi.hoisted(() => ({
  set: [] as Array<ReturnType<typeof vi.fn>>,
  request: vi.fn(),
}));

// The hook alone, without a renderer: the setters show what it would put on the screen.
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const set = vi.fn();
    state.set.push(set);
    return [typeof initial === 'function' ? initial() : initial, set];
  },
  useCallback: (callback: unknown) => callback,
  useEffect: () => {},
}));
vi.mock('../../../components/AppWorkspace', () => ({ useOptionalSessionContext: () => null }));
vi.mock('../../../platform/http/api-context', () => ({
  useApiContext: () => ({ apiRequest: vi.fn() }),
}));
vi.mock('../../../shared/workspace/use-read-requests', () => ({
  useReadRequests: () => ({
    begin: () => ({ request: state.request, isCurrent: () => true, finish: () => {} }),
  }),
}));

/** The hook declares the error last. */
const errorSetter = () => state.set[state.set.length - 1]!;

describe('the week', () => {
  it('drops an earlier failure once it has loaded again', async () => {
    state.request.mockResolvedValue({ now: '2026-12-24T10:00:00.000Z' });
    const week = useWeek(((key: string) => key) as never);
    await week.reload();
    expect(errorSetter()).toHaveBeenLastCalledWith(null);
  });
});
