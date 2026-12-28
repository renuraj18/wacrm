// ============================================================
// Broadcast resume / retry (issue #472).
//
// The dashboard wizard drives its own send loop from the browser tab
// that started the campaign, so closing the tab abandons the campaign
// mid-flight: the remaining recipients stay 'pending' and the
// broadcast sits in 'sending' forever. This module is the recovery —
// and the same machinery answers the reporter's other two asks,
// "reprocess pending" and "reprocess failed".
//
// It deliberately reuses `deliverBroadcast` rather than growing a
// second fan-out loop: same phone-variant retry, same per-recipient
// stamping, same trigger-owned counts.
//
// What it does NOT do is move the *initial* send server-side. The
// wizard still owns that; this makes an abandoned one recoverable.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { BroadcastError, type BroadcastPlan } from '@/lib/whatsapp/broadcast-core';
import { DELIVERY_LOCK_STALE_MS } from '@/lib/whatsapp/broadcast-delivery-lease';
import { chunk } from '@/lib/supabase/paged-query';
import { decrypt } from '@/lib/whatsapp/encryption';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import { sanitizePhoneForMeta, isValidE164 } from '@/lib/whatsapp/phone-utils';
import {
  cooldownRemainingMinutes,
  isPermanentFailure,
  paceDelayMs,
  passCapacity,
  type RetryOptions,
} from '@/lib/whatsapp/broadcast-retry-policy';

/** Contacts with this tag are never retried (see the Opt-out automation). */
export const OPTED_OUT_TAG = 'opted-out';

/** Postgres/PostgREST "column does not exist" — migration 073 not run yet. */
function isMissingColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42703' || error.code === 'PGRST204' || /retry_count|last_retry_at/.test(error.message ?? '');
}

/** Which recipients a resume pass picks up. */
export type ResumeScope = 'pending' | 'failed' | 'all';

export const RESUME_SCOPES: readonly ResumeScope[] = [
  'pending',
  'failed',
  'all',
];

/**
 * Recipients delivered per resume request. One pass runs inside
 * `after()`, so it is bounded by the host's function timeout — the cap
 * keeps a 5 000-recipient backlog from being one un-completable unit
 * of work. Whatever is left stays 'pending' and the caller is told how
 * many, so the UI can offer Resume again. Matches the public API's
 * per-request recipient cap.
 */
export const RESUME_MAX_PER_REQUEST = 1000;

export const RESUME_MAX_SCAN_PAGES = 25;

function scopeStatuses(scope: ResumeScope): string[] {
  if (scope === 'pending') return ['pending'];
  if (scope === 'failed') return ['failed'];
  return ['pending', 'failed'];
}

/**
 * Take the delivery lock for a broadcast.
 *
 * One conditional UPDATE, so the claim is atomic: a concurrent caller's
 * WHERE no longer matches and it gets `false`. Returns false when the
 * broadcast doesn't exist on this account, too — the caller treats both
 * as "not yours to run".
 */
export async function claimBroadcastDelivery(
  db: SupabaseClient,
  accountId: string,
  broadcastId: string,
  now: Date = new Date()
): Promise<boolean> {
  const staleCutoff = new Date(
    now.getTime() - DELIVERY_LOCK_STALE_MS
  ).toISOString();

  const { data, error } = await db
    .from('broadcasts')
    .update({ delivery_locked_at: now.toISOString(), delivery_lease_until: null })
    .eq('id', broadcastId)
    .eq('account_id', accountId)
    .or(
      `and(or(delivery_locked_at.is.null,delivery_locked_at.lt.${staleCutoff}),or(delivery_lease_until.is.null,delivery_lease_until.lt.${now.toISOString()}))`
    )
    .select('id');

  if (error) {
    console.error('[broadcast-resume] claim failed:', error.message);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

/** Release the delivery lock. Best-effort; a stale lock self-expires. */
export async function releaseBroadcastDelivery(
  db: SupabaseClient,
  broadcastId: string
): Promise<void> {
  const { error } = await db
    .from('broadcasts')
    .update({ delivery_locked_at: null })
    .eq('id', broadcastId);
  if (error) {
    console.error('[broadcast-resume] release failed:', error.message);
  }
}

export interface ResumePlan {
  plan: BroadcastPlan;
  /** In-scope recipients left over after the per-request cap. */
  remaining: number;
  /**
   * In-scope rows that can never send because their contact has no
   * usable phone. Stamped 'failed' by {@link planBroadcastResume} so
   * they stop blocking the broadcast's terminal status.
   */
  unsendable: number;
  /** Failed recipients left out of a retry, by reason. */
  skipped: { permanent: number; maxRetries: number; optedOut: number };
  /** False until migration 073 adds the per-number cap and cooldown columns. */
  retryLimitsActive: boolean;
}

interface RecipientRow {
  id: string;
  template_params: unknown;
  error_message?: string | null;
  retry_count?: number | null;
  contact_id?: string | null;
  contact: { phone?: string | null } | { phone?: string | null }[] | null;
}

async function optedOutContactIds(
  db: SupabaseClient,
  accountId: string,
  contactIds: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (contactIds.length === 0) return out;
  const { data: tag } = await db
    .from('tags')
    .select('id')
    .eq('account_id', accountId)
    .eq('name', OPTED_OUT_TAG)
    .maybeSingle();
  if (!tag?.id) return out;
  for (const ids of chunk(contactIds)) {
    const { data } = await db
      .from('contact_tags')
      .select('contact_id')
      .eq('tag_id', tag.id)
      .in('contact_id', ids);
    for (const r of (data ?? []) as { contact_id: string }[]) out.add(r.contact_id);
  }
  return out;
}

/** Supabase renders an embedded to-one join as an object or a 1-array. */
function contactPhone(row: RecipientRow): string | null {
  const c = Array.isArray(row.contact) ? row.contact[0] : row.contact;
  return c?.phone ?? null;
}

/**
 * Build a {@link BroadcastPlan} for the recipients of an existing
 * broadcast that still need sending.
 *
 * Params come off the recipient rows (frozen at plan time by migration
 * 038) rather than being re-resolved from contact data, so a resume
 * sends what the original pass would have sent even if the contact has
 * been edited since.
 *
 * Throws {@link BroadcastError}; the route maps it.
 */
export async function planBroadcastResume(
  db: SupabaseClient,
  accountId: string,
  broadcastId: string,
  scope: ResumeScope,
  retry?: RetryOptions
): Promise<ResumePlan> {
  // Retry controls apply to failed recipients only; resuming an
  // abandoned (pending) send is a first attempt, not a retry.
  const isRetry = Boolean(retry) && scope !== 'pending';

  let retryLimitsActive = true;
  let bcResult = await db
    .from('broadcasts')
    .select('id, template_name, template_language, audience_filter, last_retry_at')
    .eq('id', broadcastId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (bcResult.error && isMissingColumn(bcResult.error)) {
    retryLimitsActive = false;
    bcResult = (await db
      .from('broadcasts')
      .select('id, template_name, template_language, audience_filter')
      .eq('id', broadcastId)
      .eq('account_id', accountId)
      .maybeSingle()) as typeof bcResult;
  }
  const { data: broadcast, error: bcError } = bcResult;

  if (bcError || !broadcast) {
    throw new BroadcastError('not_found', 'Broadcast not found', 404);
  }

  if (isRetry && retry && retryLimitsActive) {
    const wait = cooldownRemainingMinutes(
      (broadcast as { last_retry_at?: string | null }).last_retry_at,
      retry.cooldownMinutes,
    );
    if (wait > 0) {
      throw new BroadcastError(
        'retry_cooldown',
        `This broadcast was retried recently. Wait ${wait} more minute${wait === 1 ? '' : 's'} before retrying again, or lower the cooldown.`,
        429
      );
    }
  }

  const perRequestCap =
    isRetry && retry
      ? Math.min(RESUME_MAX_PER_REQUEST, retry.maxRecipients, passCapacity(retry.perMinute))
      : RESUME_MAX_PER_REQUEST;
  const skipped = { permanent: 0, maxRetries: 0, optedOut: 0 };

  const statuses = scopeStatuses(scope);
  const sendable: RecipientRow[] = [];
  const unsendable: string[] = [];
  let inScopeCount: number | null = null;
  let scanned = 0;

  for (
    let page = 0;
    page < RESUME_MAX_SCAN_PAGES && sendable.length < perRequestCap;
    page++
  ) {
    const from = page * RESUME_MAX_PER_REQUEST;
    const columns = retryLimitsActive
      ? 'id, template_params, error_message, retry_count, contact_id, contact:contacts(phone)'
      : 'id, template_params, error_message, contact_id, contact:contacts(phone)';
    const runQuery = (cols: string) =>
      db
        .from('broadcast_recipients')
        .select(cols, { count: 'exact' })
        .eq('broadcast_id', broadcastId)
        .in('status', statuses)
        // Oldest first, so repeated capped passes chew through the backlog
        // in a stable order instead of re-picking the same slice.
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, from + RESUME_MAX_PER_REQUEST - 1);
    let result = await runQuery(columns);
    if (result.error && retryLimitsActive && isMissingColumn(result.error)) {
      retryLimitsActive = false;
      result = await runQuery('id, template_params, error_message, contact_id, contact:contacts(phone)');
    }
    const { data: rawRows, count, error: recError } = result;

    if (recError) {
      console.error('[broadcast-resume] recipient load failed:', recError.message);
      throw new BroadcastError('internal', 'Failed to load recipients', 500);
    }

    const rows = (rawRows ?? []) as unknown as RecipientRow[];
    if (page === 0) inScopeCount = count ?? null;
    scanned += rows.length;

    // A recipient whose contact has no usable phone can never send. Stamp
    // it failed now: leaving it 'pending' would keep the broadcast in
    // 'sending' forever, which is the very symptom being fixed.
    const optedOut =
      isRetry
        ? await optedOutContactIds(
            db,
            accountId,
            rows.map((r) => r.contact_id).filter((id): id is string => Boolean(id)),
          )
        : new Set<string>();
    for (const row of rows) {
      const sanitized = sanitizePhoneForMeta(contactPhone(row) ?? '');
      if (!isValidE164(sanitized)) {
        unsendable.push(row.id);
        continue;
      }
      if (isRetry && retry) {
        if (row.contact_id && optedOut.has(row.contact_id)) {
          skipped.optedOut++;
          continue;
        }
        if (retry.skipPermanent && isPermanentFailure(row.error_message)) {
          skipped.permanent++;
          continue;
        }
        if (retryLimitsActive && (row.retry_count ?? 0) >= retry.maxRetries) {
          skipped.maxRetries++;
          continue;
        }
      }
      sendable.push(row);
    }

    if (rows.length < RESUME_MAX_PER_REQUEST) break;
  }

  for (const ids of chunk(unsendable)) {
    await db
      .from('broadcast_recipients')
      .update({
        status: 'failed',
        error_message: 'No valid phone number on contact',
      })
      .in('id', ids);
  }

  const slice = sendable.slice(0, perRequestCap);
  const unloaded = Math.max(0, (inScopeCount ?? scanned) - scanned);
  const remaining = sendable.length - slice.length + unloaded;

  if (slice.length === 0 && remaining === 0) {
    const skippedTotal = skipped.permanent + skipped.maxRetries + skipped.optedOut;
    throw new BroadcastError(
      'nothing_to_resume',
      scope === 'failed'
        ? skippedTotal > 0
          ? `Nothing to retry: ${skipped.maxRetries} reached the retry limit, ${skipped.permanent} can't receive messages, ${skipped.optedOut} opted out.`
          : 'This broadcast has no failed recipients to retry'
        : 'This broadcast has no recipients left to send',
      400
    );
  }

  const { data: config, error: configError } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .single();
  if (configError || !config) {
    throw new BroadcastError(
      'whatsapp_not_configured',
      'WhatsApp not configured. Please set up your WhatsApp integration first.',
      400
    );
  }

  const resolvedTemplate = await resolveTemplateRow(
    db,
    accountId,
    broadcast.template_name,
    broadcast.template_language
  );
  if (resolvedTemplate.malformed) {
    throw new BroadcastError(
      'template_malformed',
      'Template row is malformed locally — run "Sync from Meta" in Settings to repair it before resuming.',
      500
    );
  }

  const plan: BroadcastPlan = {
    broadcastId,
    templateName: broadcast.template_name,
    templateLanguage: resolvedTemplate.language,
    phoneNumberId: config.phone_number_id,
    accessToken: decrypt(config.access_token),
    templateRow: resolvedTemplate.row,
    planned: slice.map((row) => ({
      recipientRowId: row.id,
      phone: sanitizePhoneForMeta(contactPhone(row) ?? ''),
      params: Array.isArray(row.template_params)
        ? row.template_params.filter((p): p is string => typeof p === 'string')
        : [],
    })),
    rejected: 0,
    headerMediaUrl: headerMediaUrlOf(broadcast),
    accountId,
    ...(isRetry && retry
      ? { paceMs: paceDelayMs(retry.perMinute), stopOnRateLimit: true }
      : {}),
  };

  if (isRetry && retryLimitsActive) {
    await recordRetryAttempt(db, broadcastId, slice);
  }

  return { plan, remaining, unsendable: unsendable.length, skipped, retryLimitsActive };
}

function headerMediaUrlOf(broadcast: unknown): string | undefined {
  const filter = (broadcast as { audience_filter?: { headerMediaUrl?: unknown } | null })
    .audience_filter;
  const url = filter?.headerMediaUrl;
  return typeof url === 'string' && url.trim() ? url.trim() : undefined;
}

/** Count this attempt against each recipient and stamp the pass time. */
async function recordRetryAttempt(
  db: SupabaseClient,
  broadcastId: string,
  rows: RecipientRow[],
): Promise<void> {
  const byCount = new Map<number, string[]>();
  for (const row of rows) {
    const next = (row.retry_count ?? 0) + 1;
    byCount.set(next, [...(byCount.get(next) ?? []), row.id]);
  }
  for (const [count, ids] of byCount) {
    for (const part of chunk(ids)) {
      await db.from('broadcast_recipients').update({ retry_count: count }).in('id', part);
    }
  }
  await db
    .from('broadcasts')
    .update({ last_retry_at: new Date().toISOString() })
    .eq('id', broadcastId);
}

/**
 * Put the broadcast back into `sending` for the duration of the pass,
 * so the detail page reads as in-flight rather than as a finished
 * campaign that is quietly still working.
 */
export async function markBroadcastSending(
  db: SupabaseClient,
  broadcastId: string
): Promise<void> {
  await db
    .from('broadcasts')
    .update({ status: 'sending', updated_at: new Date().toISOString() })
    .eq('id', broadcastId);
}
