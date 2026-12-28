import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('@/lib/whatsapp/resolve-conversation', () => ({
  resolveConversationByPhone: vi.fn(async () => ({ conversationId: 'conv-1', contactId: 'c-1' })),
}))

import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation'
import { recordBroadcastInInbox } from './broadcast-inbox'

function db(inserts: Record<string, unknown>[], insertError: unknown = null) {
  return {
    from: (table: string) => {
      const chain = {
        insert: async (row: Record<string, unknown>) => {
          inserts.push({ table, ...row })
          return { error: insertError }
        },
        update: () => chain,
        eq: () => chain,
        then: (r: (v: { error: null }) => unknown) => r({ error: null }),
      }
      return chain
    },
  } as unknown as SupabaseClient
}

const row = {
  id: 't1',
  name: 'shanthi_wholesale_group_invite_v2',
  body_text: 'Dear {{1}}, we have launched a group!',
  header_type: 'image',
} as never

describe('recordBroadcastInInbox', () => {
  it('saves the rendered template into the contact’s conversation', async () => {
    const inserts: Record<string, unknown>[] = []
    await recordBroadcastInInbox(db(inserts), 'acc-1', {
      phone: '919000000001',
      whatsappMessageId: 'wamid.1',
      templateName: 'shanthi_wholesale_group_invite_v2',
      templateRow: row,
      params: ['Sir/Madam'],
      headerMediaUrl: 'https://cdn.example.com/banner.jpg',
    })
    expect(resolveConversationByPhone).toHaveBeenCalledWith(expect.anything(), 'acc-1', '+919000000001')
    expect(inserts[0]).toMatchObject({
      table: 'messages',
      conversation_id: 'conv-1',
      content_type: 'template',
      content_text: 'Dear Sir/Madam, we have launched a group!',
      media_url: 'https://cdn.example.com/banner.jpg',
      message_id: 'wamid.1',
      status: 'sent',
    })
  })

  it('never throws — the message was already sent', async () => {
    await expect(
      recordBroadcastInInbox(db([], { message: 'boom' }), 'acc-1', {
        phone: '+919000000001',
        whatsappMessageId: 'wamid.1',
        templateName: 't',
        templateRow: null,
        params: [],
      }),
    ).resolves.toBeUndefined()
  })
})
