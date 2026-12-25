import { expect, it } from 'vitest';
import { pagePath } from './cursor-pages';

it('adds a page size and the cursor, but never a second limit', () => {
  expect(pagePath('/v1/bookings/me')).toBe('/v1/bookings/me?limit=50');
  expect(pagePath('/v1/personnel?search=M%C3%BCller', 'c1')).toBe(
    '/v1/personnel?search=M%C3%BCller&limit=50&cursor=c1',
  );
  expect(pagePath('/v1/personnel?limit=1')).toBe('/v1/personnel?limit=1');
});
