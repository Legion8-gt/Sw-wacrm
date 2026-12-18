// ============================================================
// Outbound webhook event vocabulary — pure, no I/O.
//
// An endpoint subscribes to one or more of these. Adding an event is
// one entry here plus a `dispatchWebhookEvent` call at the source of
// the event (the DB stores subscriptions as a free `text[]`, so no
// migration is needed — same model as API scopes).
// ============================================================

export const WEBHOOK_EVENTS = [
  'message.received', // an inbound WhatsApp message landed
  'message.status_updated', // a sent message advanced (sent/delivered/read)
  'conversation.created', // a new conversation was opened for a contact
  // The events below are enqueued by database triggers (migration 076)
  // into `webhook_outbox` and delivered with retries by the outbox
  // cron, so they fire however the change was made.
  'conversation.assigned', // an agent was assigned (manual or auto-routed)
  'conversation.unassigned', // the assignee was removed
  'conversation.handed_off', // the AI handed the chat to a human
  'conversation.closed',
  'conversation.reopened',
  'contact.created',
  'deal.created',
  'deal.stage_changed',
  'deal.won',
  'deal.lost',
  'broadcast.completed', // a broadcast finished sending (sent or failed)
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Human-readable descriptions (surfaced in docs / a future UI). */
export const WEBHOOK_EVENT_DESCRIPTIONS: Record<WebhookEvent, string> = {
  'message.received': 'An inbound message was received from a contact',
  'message.status_updated':
    'A message you sent changed delivery status (sent/delivered/read/failed)',
  'conversation.created': 'A new conversation was opened',
  'conversation.assigned':
    'A conversation was assigned to an agent (manually or by auto-routing)',
  'conversation.unassigned': 'A conversation lost its assignee',
  'conversation.handed_off':
    'The AI assistant handed a conversation over to a human',
  'conversation.closed': 'A conversation was closed',
  'conversation.reopened': 'A closed conversation was reopened',
  'contact.created': 'A new contact was created',
  'deal.created': 'A deal was created in a pipeline',
  'deal.stage_changed': 'A deal moved to another pipeline stage',
  'deal.won': 'A deal was marked won',
  'deal.lost': 'A deal was marked lost',
  'broadcast.completed': 'A broadcast finished sending',
};

/** Type-narrow an unknown value into a valid `WebhookEvent`. */
export function isWebhookEvent(value: unknown): value is WebhookEvent {
  return (
    typeof value === 'string' &&
    (WEBHOOK_EVENTS as readonly string[]).includes(value)
  );
}

/**
 * Validate + de-duplicate a caller-supplied event list. Returns the
 * cleaned list, or `null` if any entry is unknown (callers turn that
 * into a 400). An empty list is rejected as `null` too — an endpoint
 * subscribed to nothing is almost certainly a mistake.
 */
export function normalizeEvents(input: unknown): WebhookEvent[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const out: WebhookEvent[] = [];
  for (const entry of input) {
    if (!isWebhookEvent(entry)) return null;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}
