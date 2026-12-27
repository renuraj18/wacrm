import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const sendTemplateMessage = vi.fn()
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: (...args: unknown[]) => sendTemplateMessage(...args),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => v }))
vi.mock('@/lib/api/v1/contacts', () => ({ findOrCreateContact: vi.fn() }))

import { deliverBroadcast, type BroadcastPlan } from './broadcast-core'

function db(updates: Record<string, unknown>[]): SupabaseClient {
  return {
    from() {
      const b: Record<string, unknown> = {
        update: (row: Record<string, unknown>) => {
          updates.push(row)
          return b
        },
        select: () => b,
        eq: () => b,
        in: () => b,
        neq: () => b,
        limit: () => b,
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (r: { data: unknown[]; count: number; error: null }) => unknown) =>
          resolve({ data: [], count: 0, error: null }),
      }
      return b
    },
  } as unknown as SupabaseClient
}

function plan(extra: Partial<BroadcastPlan> = {}): BroadcastPlan {
  return {
    broadcastId: 'bc-1',
    templateName: 't',
    templateLanguage: 'en_US',
    phoneNumberId: 'pn',
    accessToken: 'tok',
    templateRow: null,
    rejected: 0,
    planned: ['1', '2', '3'].map((n) => ({ recipientRowId: `r${n}`, phone: `91900000000${n}`, params: ['Ravi'] })),
    ...extra,
  }
}

describe('deliverBroadcast — retry pass controls', () => {
  beforeEach(() => sendTemplateMessage.mockReset())

  it('stops at the first rate-limit error and leaves the rest untouched', async () => {
    sendTemplateMessage
      .mockResolvedValueOnce({ messageId: 'wamid.1' })
      .mockRejectedValueOnce(new Error('(#130429) Rate limit hit'))
    const updates: Record<string, unknown>[] = []
    const outcome = await deliverBroadcast(db(updates), plan({ stopOnRateLimit: true }))
    expect(sendTemplateMessage).toHaveBeenCalledTimes(2)
    expect(outcome).toEqual({ sent: 1, failed: 1, skippedAfterRateLimit: 1, stoppedOnRateLimit: true })
  })

  it('keeps going past a rate limit when not asked to stop', async () => {
    const err = () => new Error('(#130429) Rate limit hit')
    sendTemplateMessage
      .mockRejectedValueOnce(err())
      .mockRejectedValueOnce(err())
      .mockRejectedValueOnce(err())
    const outcome = await deliverBroadcast(db([]), plan())
    expect(sendTemplateMessage).toHaveBeenCalledTimes(3)
    expect(outcome).toMatchObject({ failed: 3, stoppedOnRateLimit: false })
  })

  it('sends the saved header image', async () => {
    sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.x' })
    await deliverBroadcast(db([]), plan({ headerMediaUrl: 'https://cdn.example.com/b.jpg', planned: plan().planned.slice(0, 1) }))
    expect(sendTemplateMessage.mock.calls[0][0]).toMatchObject({
      messageParams: { headerMediaUrl: 'https://cdn.example.com/b.jpg' },
    })
  })

  it('waits between sends when paced', async () => {
    vi.useFakeTimers()
    sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.x' })
    const run = deliverBroadcast(db([]), plan({ paceMs: 3000 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(sendTemplateMessage).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3000)
    expect(sendTemplateMessage).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(3000)
    await run
    expect(sendTemplateMessage).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })
})
