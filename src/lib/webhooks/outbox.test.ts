import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/webhooks/deliver', () => ({
  deliverOne: vi.fn(),
}));

import { deliverOne } from '@/lib/webhooks/deliver';
import {
  MAX_ATTEMPTS,
  RETRY_SCHEDULE_MINUTES,
  drainWebhookOutbox,
  nextAttemptAt,
  outboxPayload,
  type OutboxRow,
} from './outbox';

const NOW = new Date('2026-12-18T00:00:00.000Z');

describe('nextAttemptAt', () => {
  it('follows the retry schedule', () => {
    RETRY_SCHEDULE_MINUTES.forEach((minutes, i) => {
      expect(nextAttemptAt(i + 1, NOW)?.getTime()).toBe(
        NOW.getTime() + minutes * 60_000
      );
    });
  });
  it('gives up after the last attempt', () => {
    expect(nextAttemptAt(MAX_ATTEMPTS, NOW)).toBeNull();
    expect(nextAttemptAt(MAX_ATTEMPTS + 3, NOW)).toBeNull();
  });
});

const row = (over: Partial<OutboxRow> = {}): OutboxRow => ({
  id: 'row-1',
  event_id: 'evt-1',
  account_id: 'acc-1',
  endpoint_id: 'ep-1',
  event: 'deal.won',
  data: { deal_id: 'd1' },
  occurred_at: NOW.toISOString(),
  attempts: 1,
  ...over,
});

describe('outboxPayload', () => {
  it('uses the event id so retries and fan-out dedupe', () => {
    expect(JSON.parse(outboxPayload(row()))).toEqual({
      id: 'evt-1',
      event: 'deal.won',
      occurred_at: NOW.toISOString(),
      account_id: 'acc-1',
      data: { deal_id: 'd1' },
    });
  });
});

function makeDb(claimed: OutboxRow[], endpoints: Record<string, unknown>[]) {
  const updates: { id: string; patch: Record<string, unknown> }[] = [];
  const db = {
    rpc: vi.fn(async () => ({ data: claimed, error: null })),
    from: (table: string) => {
      if (table === 'webhook_endpoints') {
        return {
          select: () => ({
            in: async () => ({ data: endpoints, error: null }),
          }),
        };
      }
      return {
        update: (patch: Record<string, unknown>) => ({
          eq: async (_col: string, id: string) => {
            updates.push({ id, patch });
            return { error: null };
          },
        }),
        delete: () => ({ eq: () => ({ lt: async () => ({ error: null }) }) }),
      };
    },
  };
  return { db: db as unknown as SupabaseClient, updates };
}

const endpoint = {
  id: 'ep-1',
  url: 'https://example.com/h',
  secret: 's',
  is_active: true,
};

describe('drainWebhookOutbox', () => {
  beforeEach(() => vi.mocked(deliverOne).mockReset());

  it('marks a successful delivery delivered', async () => {
    vi.mocked(deliverOne).mockResolvedValue({ ok: true });
    const { db, updates } = makeDb([row()], [endpoint]);
    const res = await drainWebhookOutbox(db);
    expect(res).toEqual({ claimed: 1, delivered: 1, retrying: 0, failed: 0 });
    expect(updates[0].patch.status).toBe('delivered');
  });

  it('schedules a retry on failure', async () => {
    vi.mocked(deliverOne).mockResolvedValue({
      ok: false,
      error: 'endpoint responded 500',
    });
    const { db, updates } = makeDb([row({ attempts: 2 })], [endpoint]);
    const res = await drainWebhookOutbox(db);
    expect(res.retrying).toBe(1);
    expect(updates[0].patch).toMatchObject({
      status: 'pending',
      last_error: 'endpoint responded 500',
    });
    expect(typeof updates[0].patch.next_attempt_at).toBe('string');
  });

  it('gives up after the last attempt', async () => {
    vi.mocked(deliverOne).mockResolvedValue({ ok: false, error: 'timeout' });
    const { db, updates } = makeDb(
      [row({ attempts: MAX_ATTEMPTS })],
      [endpoint]
    );
    const res = await drainWebhookOutbox(db);
    expect(res.failed).toBe(1);
    expect(updates[0].patch.status).toBe('failed');
  });

  it('fails rows whose endpoint was disabled, without sending', async () => {
    const { db, updates } = makeDb(
      [row()],
      [{ ...endpoint, is_active: false }]
    );
    const res = await drainWebhookOutbox(db);
    expect(res.failed).toBe(1);
    expect(deliverOne).not.toHaveBeenCalled();
    expect(updates[0].patch.status).toBe('failed');
  });
});
