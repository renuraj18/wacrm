// ============================================================
// Retry controls for "Retry failed" on a broadcast.
//
// A retry re-sends a marketing template to people whose first send
// failed. Done carelessly it makes things worse: back-to-back retries at
// full speed trip Meta's rate limit (#130429), and re-sending to numbers
// that can never receive (not on WhatsApp, opted out of marketing…)
// only adds failures and can lower the number's quality rating.
//
// So every retry pass is bounded by these options, chosen in the UI:
//   - maxRecipients   how many to send this pass
//   - perMinute       pacing between sends
//   - maxRetries      per number, across passes (needs migration 073)
//   - cooldownMinutes minimum gap between passes (needs migration 073)
//   - skipPermanent   leave out errors a retry can't fix
// ============================================================

export interface RetryOptions {
  maxRecipients: number;
  perMinute: number;
  maxRetries: number;
  cooldownMinutes: number;
  skipPermanent: boolean;
}

export const RETRY_DEFAULTS: RetryOptions = {
  maxRecipients: 50,
  perMinute: 20,
  maxRetries: 2,
  cooldownMinutes: 60,
  skipPermanent: true,
};

export const RETRY_LIMITS = {
  maxRecipients: { min: 1, max: 1000 },
  perMinute: { min: 1, max: 60 },
  maxRetries: { min: 1, max: 10 },
  cooldownMinutes: { min: 0, max: 1440 },
} as const;

/**
 * Seconds of sending one pass may use. The resume route runs inside
 * `after()` with maxDuration 300s; keep headroom for planning and the
 * final status write.
 */
export const RETRY_PASS_BUDGET_SECONDS = 240;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Parse untrusted request input into bounded options (defaults for anything missing). */
export function normalizeRetryOptions(input: unknown): RetryOptions {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  return {
    maxRecipients: clampInt(o.maxRecipients, RETRY_LIMITS.maxRecipients.min, RETRY_LIMITS.maxRecipients.max, RETRY_DEFAULTS.maxRecipients),
    perMinute: clampInt(o.perMinute, RETRY_LIMITS.perMinute.min, RETRY_LIMITS.perMinute.max, RETRY_DEFAULTS.perMinute),
    maxRetries: clampInt(o.maxRetries, RETRY_LIMITS.maxRetries.min, RETRY_LIMITS.maxRetries.max, RETRY_DEFAULTS.maxRetries),
    cooldownMinutes: clampInt(o.cooldownMinutes, RETRY_LIMITS.cooldownMinutes.min, RETRY_LIMITS.cooldownMinutes.max, RETRY_DEFAULTS.cooldownMinutes),
    skipPermanent: typeof o.skipPermanent === 'boolean' ? o.skipPermanent : RETRY_DEFAULTS.skipPermanent,
  };
}

/** Milliseconds to wait between sends for a messages-per-minute pace. */
export function paceDelayMs(perMinute: number): number {
  return Math.ceil(60_000 / Math.max(1, perMinute));
}

/** Most recipients one pass can send at this pace within the time budget. */
export function passCapacity(perMinute: number): number {
  return Math.max(1, Math.floor((RETRY_PASS_BUDGET_SECONDS * perMinute) / 60));
}

/** Meta error code in a stored error message: "(#131026) …" or "[131026] …". */
export function metaErrorCode(message: string | null | undefined): number | null {
  if (!message) return null;
  const m = message.match(/[[(]#?(\d{3,6})[\])]/);
  return m ? Number(m[1]) : null;
}

/**
 * Failures a retry can't fix. Re-sending only produces another failure.
 *   131026 message undeliverable (not on WhatsApp / old app / not accepted terms)
 *   131030 recipient not in allowed list (test numbers)
 *   131049 Meta held back marketing to this user ("healthy ecosystem")
 *   131050 user stopped marketing messages from this business
 *   131051 unsupported message type
 *   131021 recipient is the sender
 *   133010 phone number not registered
 *   1013   user is not a WhatsApp user
 */
const PERMANENT_CODES = new Set([131026, 131030, 131049, 131050, 131051, 131021, 133010, 1013]);

export function isPermanentFailure(message: string | null | undefined): boolean {
  const code = metaErrorCode(message);
  return code !== null && PERMANENT_CODES.has(code);
}

/** Meta throttling codes: stop the pass instead of sending into the limit. */
const RATE_LIMIT_CODES = new Set([4, 80007, 130429, 131048, 131056]);

export function isRateLimitFailure(message: string | null | undefined): boolean {
  if (!message) return false;
  const code = metaErrorCode(message);
  if (code !== null && RATE_LIMIT_CODES.has(code)) return true;
  return /rate limit|too many messages/i.test(message);
}

/** Minutes left before another retry pass is allowed, or 0. */
export function cooldownRemainingMinutes(
  lastRetryAt: string | null | undefined,
  cooldownMinutes: number,
  now: Date = new Date(),
): number {
  if (!lastRetryAt || cooldownMinutes <= 0) return 0;
  const last = Date.parse(lastRetryAt);
  if (!Number.isFinite(last)) return 0;
  const leftMs = last + cooldownMinutes * 60_000 - now.getTime();
  return leftMs > 0 ? Math.ceil(leftMs / 60_000) : 0;
}
