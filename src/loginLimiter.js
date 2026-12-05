// Exponential backoff for login attempts, to resist brute-force / credential-stuffing.
//
// State is kept per (client IP + email). The first FREE_ATTEMPTS failures are free;
// after that the required wait doubles with each additional failure (1s, 2s, 4s, ...)
// up to MAX_DELAY_MS. A successful login clears the record. Idle records are swept so
// the map can't grow without bound.
//
// NOTE: state is in-memory and therefore per-process. Behind a load balancer with more
// than one service instance this would need a shared store (e.g. Redis or a DB table)
// so backoff is enforced across instances.

const FREE_ATTEMPTS = 5; // failures allowed before any delay is imposed
const BASE_DELAY_MS = 1000; // first penalty wait = 1s
const MAX_DELAY_MS = 15 * 60 * 1000; // cap each wait at 15 minutes
const ENTRY_TTL_MS = 60 * 60 * 1000; // forget a key this long after its lockout ends

const attempts = new Map(); // key -> { failures, nextAllowedAt }

function keyFor(req) {
  const email = (req.body && req.body.email) || 'unknown';
  return `${req.ip}|${String(email).toLowerCase()}`;
}

// Milliseconds the caller must still wait, or 0 if an attempt is allowed now.
function retryAfterMs(key, now = Date.now()) {
  const rec = attempts.get(key);
  if (!rec) return 0;
  return Math.max(0, rec.nextAllowedAt - now);
}

// Record a failed credential check and (re)compute the backoff window.
function recordFailure(key, now = Date.now()) {
  const rec = attempts.get(key) || { failures: 0, nextAllowedAt: 0 };
  rec.failures += 1;
  if (rec.failures > FREE_ATTEMPTS) {
    const over = rec.failures - FREE_ATTEMPTS; // 1, 2, 3, ...
    const delay = Math.min(BASE_DELAY_MS * 2 ** (over - 1), MAX_DELAY_MS);
    rec.nextAllowedAt = now + delay;
  }
  attempts.set(key, rec);
  return rec;
}

function recordSuccess(key) {
  attempts.delete(key);
}

// Drop keys whose lockout ended more than ENTRY_TTL_MS ago.
function sweep(now = Date.now()) {
  for (const [key, rec] of attempts) {
    if (rec.nextAllowedAt + ENTRY_TTL_MS < now) {
      attempts.delete(key);
    }
  }
}

// unref() so this timer never keeps the process (or the Jest runner) alive.
const sweepTimer = setInterval(() => sweep(), ENTRY_TTL_MS);
if (sweepTimer.unref) sweepTimer.unref();

// Clear all state (used by tests).
function reset() {
  attempts.clear();
}

module.exports = {
  keyFor,
  retryAfterMs,
  recordFailure,
  recordSuccess,
  sweep,
  reset,
  FREE_ATTEMPTS,
  BASE_DELAY_MS,
  MAX_DELAY_MS,
};
