// ============================================================
// Put a sent broadcast message into the contact's inbox thread.
//
// Broadcasts used to go straight to Meta and only into
// broadcast_recipients, so the inbox showed nothing until the customer
// replied — staff couldn't see what a contact had been sent, and the
// message's delivered/read ticks had nowhere to show. Every other sender
// (inbox replies, automations, the shop bot) already records its
// messages; this does the same for broadcasts.
//
// Best effort: Meta has already accepted the message, so a failure here
// is logged and never turns the send into a failure.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import type { MessageTemplate } from '@/types';
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation';
import { templateContentText, templateHeaderMediaUrl } from '@/lib/whatsapp/template-body';

export interface BroadcastInboxEntry {
  /** Digits-only (Meta form) or +E.164 phone the message went to. */
  phone: string;
  whatsappMessageId: string;
  templateName: string;
  templateRow: MessageTemplate | null;
  params: string[];
  headerMediaUrl?: string | null;
}

export async function recordBroadcastInInbox(
  db: SupabaseClient,
  accountId: string,
  entry: BroadcastInboxEntry,
): Promise<void> {
  try {
    const phone = entry.phone.startsWith('+') ? entry.phone : `+${entry.phone}`;
    const { conversationId } = await resolveConversationByPhone(db, accountId, phone);

    const contentText =
      templateContentText(entry.templateRow, entry.params) ?? `[template:${entry.templateName}]`;
    const now = new Date().toISOString();

    const { error } = await db.from('messages').insert({
      conversation_id: conversationId,
      sender_type: 'bot',
      content_type: 'template',
      content_text: contentText,
      media_url: templateHeaderMediaUrl(
        entry.templateRow,
        entry.headerMediaUrl ? { headerMediaUrl: entry.headerMediaUrl } : undefined,
      ),
      template_name: entry.templateName,
      message_id: entry.whatsappMessageId,
      status: 'sent',
    });
    if (error) throw error;

    await db
      .from('conversations')
      .update({ last_message_text: contentText, last_message_at: now, updated_at: now })
      .eq('id', conversationId)
      .eq('account_id', accountId);
  } catch (err) {
    console.error('Could not add broadcast message to the inbox:', err);
  }
}
