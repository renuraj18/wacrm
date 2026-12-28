import { beforeEach, describe, expect, it, vi } from 'vitest'

// Records every broadcast_recipients update the route makes.
const updates: { row: Record<string, unknown>; filters: [string, unknown][] }[] = []
const sendTemplateMessage = vi.fn()
const recordBroadcastInInbox = vi.fn()

vi.mock('@/lib/auth/account', () => ({
  requireRole: async () => ({
    accountId: 'acc-1',
    userId: 'user-1',
    role: 'agent',
    supabase: {
      from: (table: string) => {
        if (table === 'whatsapp_config') {
          const chain = {
            select: () => chain,
            eq: () => chain,
            single: async () => ({
              data: { phone_number_id: 'pn-1', access_token: 'enc' },
              error: null,
            }),
          }
          return chain
        }
        // broadcast_recipients
        let entry: { row: Record<string, unknown>; filters: [string, unknown][] }
        const chain = {
          update: (row: Record<string, unknown>) => {
            entry = { row, filters: [] }
            updates.push(entry)
            return chain
          },
          eq: (col: string, val: unknown) => {
            entry.filters.push([col, val])
            return chain
          },
          then: (resolve: (r: { error: null }) => unknown) => resolve({ error: null }),
        }
        return chain
      },
    },
  }),
  toErrorResponse: (e: unknown) => {
    throw e
  },
}))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: vi.fn(),
  RATE_LIMITS: { broadcast: {} },
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => v }))
vi.mock('@/lib/whatsapp/template-body', () => ({
  resolveTemplateRow: async () => ({ row: null, language: 'en_US', malformed: false }),
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: (...args: unknown[]) => sendTemplateMessage(...args),
}))

vi.mock('@/lib/whatsapp/broadcast-inbox', () => ({
  recordBroadcastInInbox: (...args: unknown[]) => recordBroadcastInInbox(...args),
}))

import { POST } from './route'

function request(recipients: unknown[]) {
  return new Request('http://localhost/api/whatsapp/broadcast', {
    method: 'POST',
    body: JSON.stringify({ recipients, template_name: 't', template_language: 'en_US' }),
  })
}

describe('POST /api/whatsapp/broadcast — saves the message id right away', () => {
  beforeEach(() => {
    updates.length = 0
    sendTemplateMessage.mockReset()
    recordBroadcastInInbox.mockReset()
  })

  it('stamps the recipient row sent with Meta’s id before responding', async () => {
    sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.ABC' })
    const res = await POST(request([{ phone: '+919000000001', params: ['Ravi'], recipient_id: 'row-1' }]))
    expect(res.status).toBe(200)
    expect(updates).toHaveLength(1)
    expect(updates[0].row).toMatchObject({ status: 'sent', whatsapp_message_id: 'wamid.ABC' })
    expect(updates[0].filters).toEqual([
      ['id', 'row-1'],
      ['status', 'pending'],
    ])
  })

  it('adds the sent message to the contact’s inbox', async () => {
    sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.ABC' })
    await POST(request([{ phone: '+919000000001', params: [''], recipient_id: 'row-1' }]))
    expect(recordBroadcastInInbox).toHaveBeenCalledTimes(1)
    expect(recordBroadcastInInbox.mock.calls[0][1]).toBe('acc-1')
    expect(recordBroadcastInInbox.mock.calls[0][2]).toMatchObject({
      phone: '919000000001',
      whatsappMessageId: 'wamid.ABC',
      templateName: 't',
      params: ['Sir/Madam'],
    })
  })

  it('leaves rows alone when no recipient id is sent (older callers)', async () => {
    sendTemplateMessage.mockResolvedValue({ messageId: 'wamid.ABC' })
    await POST(request([{ phone: '+919000000001', params: ['Ravi'] }]))
    expect(updates).toHaveLength(0)
  })

  it('does not stamp a send Meta rejected', async () => {
    sendTemplateMessage.mockRejectedValueOnce(new Error('(#131026) Message undeliverable'))
    await POST(request([{ phone: '+919000000001', params: ['Ravi'], recipient_id: 'row-1' }]))
    expect(updates).toHaveLength(0)
    expect(recordBroadcastInInbox).not.toHaveBeenCalled()
  })
})
