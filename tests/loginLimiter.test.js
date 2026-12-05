const limiter = require('../src/loginLimiter.js');

beforeEach(() => limiter.reset());

test('keyFor combines ip and lowercased email', () => {
  const key = limiter.keyFor({ ip: '1.2.3.4', body: { email: 'VICTIM@jwt.com' } });
  expect(key).toBe('1.2.3.4|victim@jwt.com');
});

test('no wait before the free attempts are used up', () => {
  const key = 'ip|a@jwt.com';
  const now = 1_000_000;
  for (let i = 0; i < limiter.FREE_ATTEMPTS; i++) {
    limiter.recordFailure(key, now);
  }
  expect(limiter.retryAfterMs(key, now)).toBe(0);
});

test('wait grows exponentially after the free attempts', () => {
  const key = 'ip|a@jwt.com';
  const now = 1_000_000;
  // Burn the free attempts (no penalty yet).
  for (let i = 0; i < limiter.FREE_ATTEMPTS; i++) limiter.recordFailure(key, now);

  // 1st penalised failure -> BASE_DELAY_MS, then doubles each time.
  limiter.recordFailure(key, now);
  expect(limiter.retryAfterMs(key, now)).toBe(limiter.BASE_DELAY_MS);

  limiter.recordFailure(key, now);
  expect(limiter.retryAfterMs(key, now)).toBe(limiter.BASE_DELAY_MS * 2);

  limiter.recordFailure(key, now);
  expect(limiter.retryAfterMs(key, now)).toBe(limiter.BASE_DELAY_MS * 4);
});

test('wait is capped at MAX_DELAY_MS', () => {
  const key = 'ip|a@jwt.com';
  const now = 1_000_000;
  for (let i = 0; i < limiter.FREE_ATTEMPTS + 40; i++) limiter.recordFailure(key, now);
  expect(limiter.retryAfterMs(key, now)).toBe(limiter.MAX_DELAY_MS);
});

test('the wait counts down as time passes', () => {
  const key = 'ip|a@jwt.com';
  const now = 1_000_000;
  for (let i = 0; i <= limiter.FREE_ATTEMPTS; i++) limiter.recordFailure(key, now);
  expect(limiter.retryAfterMs(key, now)).toBe(limiter.BASE_DELAY_MS);
  expect(limiter.retryAfterMs(key, now + limiter.BASE_DELAY_MS)).toBe(0);
});

test('a success clears the backoff', () => {
  const key = 'ip|a@jwt.com';
  const now = 1_000_000;
  for (let i = 0; i <= limiter.FREE_ATTEMPTS; i++) limiter.recordFailure(key, now);
  expect(limiter.retryAfterMs(key, now)).toBeGreaterThan(0);

  limiter.recordSuccess(key);
  expect(limiter.retryAfterMs(key, now)).toBe(0);
});

test('sweep drops keys whose lockout ended long ago', () => {
  const key = 'ip|a@jwt.com';
  const now = 1_000_000;
  for (let i = 0; i <= limiter.FREE_ATTEMPTS; i++) limiter.recordFailure(key, now);
  // Far in the future, past the retention window.
  limiter.sweep(now + 10 * 60 * 60 * 1000);
  expect(limiter.retryAfterMs(key, now + 10 * 60 * 60 * 1000)).toBe(0);
});
