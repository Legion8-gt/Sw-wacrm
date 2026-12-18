// ============================================================
// Durable webhook outbox (migration 076).
//
// Database triggers write one `webhook_outbox` row per (event,
// subscribed endpoint). `drainWebhookOutbox` — called by the
// `/api/webhooks/cron` route — claims due rows, delivers each with the
// same signature / SSRF guard as live delivery (`deliverOne`), and
// either marks it delivered or schedules a retry with backoff. After
// MAX_ATTEMPTS a row is marked `failed` and kept for the log.
//
// Delivery is at-least-once: the payload `id` is the event id, shared
// by every endpoint row of one event and stable across retries, so a
// receiver can dedupe on it.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { deliverOne, type EndpointRow } from '@/lib/webhooks/deliver';
import { isWebhookEvent } from '@/lib/webhooks/events';

/** Minutes to wait after the Nth failed attempt (1-based). */
export const RETRY_SCHEDULE_MINUTES = [1, 5, 30, 120, 360, 720] as const;

/** Give up after this many attempts (first try + retries). */
export const MAX_ATTEMPTS = RETRY_SCHEDULE_MINUTES.length + 1;

/** Delivered rows older than this are pruned on each drain. */
export const KEEP_DELIVERED_DAYS = 30;

export interface OutboxRow {
  id: string;
  event_id: string;
  account_id: string;
  endpoint_id: string;
  event: string;
  data: unknown;
  occurred_at: string;
  attempts: number;
}

export interface DrainResult {
  claimed: number;
  delivered: number;
  retrying: number;
  failed: number;
}

/**
 * When to try again after `attempts` failed tries, or `null` when the
 * row should be given up on.
 */
export function nextAttemptAt(
  attempts: number,
  now: Date = new Date()
): Date | null {
  if (attempts >= MAX_ATTEMPTS) return null;
  const idx =
    Math.min(Math.max(attempts, 1), RETRY_SCHEDULE_MINUTES.length) - 1;
  return new Date(now.getTime() + RETRY_SCHEDULE_MINUTES[idx] * 60_000);
}

/** The exact JSON body sent for an outbox row (same shape as live delivery). */
export function outboxPayload(row: OutboxRow): string {
  return JSON.stringify({
    id: row.event_id,
    event: row.event,
    occurred_at: row.occurred_at,
    account_id: row.account_id,
    data: row.data,
  });
}

export async function drainWebhookOutbox(
  db: SupabaseClient,
  limit = 50
): Promise<DrainResult> {
  const result: DrainResult = {
    claimed: 0,
    delivered: 0,
    retrying: 0,
    failed: 0,
  };

  const { data: claimed, error } = await db.rpc('claim_webhook_outbox', {
    p_limit: limit,
    p_lease_seconds: 120,
  });
  if (error) throw error;
  const rows = (claimed ?? []) as OutboxRow[];
  result.claimed = rows.length;

  if (rows.length > 0) {
    const endpointIds = [...new Set(rows.map((r) => r.endpoint_id))];
    const { data: eps, error: epError } = await db
      .from('webhook_endpoints')
      .select('id, url, secret, is_active')
      .in('id', endpointIds);
    if (epError) throw epError;
    const endpoints = new Map(
      ((eps ?? []) as (EndpointRow & { is_active: boolean })[]).map((e) => [
        e.id,
        e,
      ])
    );

    for (const row of rows) {
      const endpoint = endpoints.get(row.endpoint_id);
      if (!endpoint || !endpoint.is_active || !isWebhookEvent(row.event)) {
        await settle(db, row.id, {
          status: 'failed',
          last_error:
            !endpoint || !endpoint.is_active
              ? 'endpoint disabled or removed'
              : 'unknown event',
        });
        result.failed++;
        continue;
      }

      const outcome = await deliverOne(
        db,
        endpoint,
        row.event,
        outboxPayload(row),
        Math.floor(Date.now() / 1000)
      );

      if (outcome.ok) {
        await settle(db, row.id, {
          status: 'delivered',
          delivered_at: new Date().toISOString(),
          last_error: null,
        });
        result.delivered++;
        continue;
      }

      const retryAt = nextAttemptAt(row.attempts);
      if (retryAt) {
        await settle(db, row.id, {
          status: 'pending',
          next_attempt_at: retryAt.toISOString(),
          last_error: outcome.error ?? 'delivery failed',
        });
        result.retrying++;
      } else {
        await settle(db, row.id, {
          status: 'failed',
          last_error: outcome.error ?? 'delivery failed',
        });
        result.failed++;
      }
    }
  }

  // Keep the table small: delivered rows are only useful as a recent log.
  const cutoff = new Date(
    Date.now() - KEEP_DELIVERED_DAYS * 86_400_000
  ).toISOString();
  const { error: pruneError } = await db
    .from('webhook_outbox')
    .delete()
    .eq('status', 'delivered')
    .lt('delivered_at', cutoff);
  if (pruneError)
    console.warn('[webhooks] outbox prune failed:', pruneError.message);

  return result;
}

async function settle(
  db: SupabaseClient,
  id: string,
  patch: Record<string, unknown>
): Promise<void> {
  const { error } = await db
    .from('webhook_outbox')
    .update({ ...patch, locked_until: null })
    .eq('id', id);
  if (error)
    console.error('[webhooks] outbox update failed for', id, error.message);
}
