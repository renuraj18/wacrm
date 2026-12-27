import { describe, expect, it } from 'vitest'

import {
  RETRY_DEFAULTS,
  cooldownRemainingMinutes,
  isPermanentFailure,
  isRateLimitFailure,
  metaErrorCode,
  normalizeRetryOptions,
  paceDelayMs,
  passCapacity,
} from './broadcast-retry-policy'

describe('broadcast retry policy', () => {
  it('reads Meta codes from both stored error formats', () => {
    expect(metaErrorCode('(#131008) Required parameter is missing')).toBe(131008)
    expect(metaErrorCode('[130429] Rate limit hit: too many messages')).toBe(130429)
    expect(metaErrorCode('Unknown error')).toBeNull()
  })

  it('classifies permanent and rate-limit failures', () => {
    expect(isPermanentFailure('(#131026) Message undeliverable')).toBe(true)
    expect(isPermanentFailure('[130429] Rate limit hit')).toBe(false)
    expect(isRateLimitFailure('[130429] Rate limit hit')).toBe(true)
    expect(isRateLimitFailure('(#131056) pair rate limit')).toBe(true)
    expect(isRateLimitFailure('(#131026) Message undeliverable')).toBe(false)
  })

  it('bounds untrusted options and fills defaults', () => {
    expect(normalizeRetryOptions(undefined)).toEqual(RETRY_DEFAULTS)
    expect(
      normalizeRetryOptions({ maxRecipients: 99999, perMinute: 0, maxRetries: '3', cooldownMinutes: -5, skipPermanent: false }),
    ).toEqual({ maxRecipients: 1000, perMinute: 1, maxRetries: 3, cooldownMinutes: 0, skipPermanent: false })
  })

  it('paces and caps a pass to fit the time budget', () => {
    expect(paceDelayMs(20)).toBe(3000)
    expect(passCapacity(20)).toBe(80)
    expect(passCapacity(60)).toBe(240)
  })

  it('computes the remaining cooldown', () => {
    const now = new Date('2026-12-27T08:00:00Z')
    expect(cooldownRemainingMinutes('2026-12-27T07:30:00Z', 60, now)).toBe(30)
    expect(cooldownRemainingMinutes('2026-12-27T06:30:00Z', 60, now)).toBe(0)
    expect(cooldownRemainingMinutes(null, 60, now)).toBe(0)
    expect(cooldownRemainingMinutes('2026-12-27T07:59:00Z', 0, now)).toBe(0)
  })
})
