import { describe, expect, it, vi } from 'vitest';
import { useBookings } from './use-bookings';

const state = vi.hoisted(() => ({ set: [] as Array<ReturnType<typeof vi.fn>> }));

// The hook alone, without a renderer: the setters show what it would put on the screen.
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const set = vi.fn();
    state.set.push(set);
    return [initial, set];
  },
  useCallback: (callback: unknown) => callback,
  useEffect: () => {},
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('../../../components/AppWorkspace', () => ({ useOptionalSessionContext: () => null }));
vi.mock('../../../platform/http/api-context', () => ({
  useApiContext: () => ({ apiRequest: vi.fn() }),
}));
vi.mock('../../../shared/workspace/use-read-requests', () => ({
  useReadRequests: () => ({
    begin: () => ({
      request: async () => ({ items: [], nextCursor: null }),
      isCurrent: () => true,
      finish: () => {},
    }),
  }),
}));

describe('the list of bookings', () => {
  it('drops an earlier failure when more are loaded', async () => {
    const bookings = useBookings(((key: string) => key) as never);
    await bookings.loadMore();
    // The hook declares the error last.
    expect(state.set[state.set.length - 1]).toHaveBeenLastCalledWith(null);
  });
});
