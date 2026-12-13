import type { SupabaseClient } from '@supabase/supabase-js';
import { loadAiConfig } from '@/lib/ai/config';

// ============================================================
// Auto-routing (migration 071).
//
// After an inbound has been offered to the AI, a thread that still has
// no owner and that the AI is NOT going to keep answering is handed to
// a teammate by the `route_conversation` RPC (round-robin or
// least-busy, per the account's setting). That covers:
//   - AI handed off (it flips ai_autoreply_disabled),
//   - AI used up its per-conversation reply cap,
//   - AI auto-reply is off, or stands down for message automations.
// The RPC itself no-ops when the account's strategy is 'manual', so
// accounts that never opt in see no change.
// ============================================================

export type RoutingStrategy = 'manual' | 'round_robin' | 'least_busy';

export const ROUTING_STRATEGIES: readonly RoutingStrategy[] = [
  'manual',
  'round_robin',
  'least_busy',
];

export function isRoutingStrategy(value: unknown): value is RoutingStrategy {
  return (
    typeof value === 'string' &&
    (ROUTING_STRATEGIES as readonly string[]).includes(value)
  );
}

export interface RoutingConversationState {
  assignedAgentId: string | null;
  status: string;
  aiAutoreplyDisabled: boolean;
  aiReplyCount: number;
}

export interface RoutingAiState {
  /** AI auto-reply is configured, active and switched on. */
  autoReplyOn: boolean;
  maxRepliesPerConversation: number;
  /** The account has message-level automations, so the AI stands down. */
  hasAutoResponders: boolean;
}

/** Pure decision: does this thread need a human now? */
export function needsHumanRouting(
  conv: RoutingConversationState,
  ai: RoutingAiState
): boolean {
  if (conv.assignedAgentId) return false;
  if (conv.status === 'closed') return false;
  const aiKeepsAnswering =
    ai.autoReplyOn &&
    !ai.hasAutoResponders &&
    !conv.aiAutoreplyDisabled &&
    conv.aiReplyCount < ai.maxRepliesPerConversation;
  return !aiKeepsAnswering;
}

/**
 * Route the conversation to a teammate if it needs a human. Returns the
 * assigned user id, or null when nothing changed. Never throws — a
 * routing failure leaves the thread in the shared queue, as before.
 */
export async function autoRouteIfNeeded(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string }
): Promise<string | null> {
  try {
    const { data: account } = await db
      .from('accounts')
      .select('routing_strategy')
      .eq('id', args.accountId)
      .maybeSingle();
    if (
      !account ||
      !isRoutingStrategy(account.routing_strategy) ||
      account.routing_strategy === 'manual'
    ) {
      return null;
    }

    const { data: conv } = await db
      .from('conversations')
      .select(
        'assigned_agent_id, status, ai_autoreply_disabled, ai_reply_count'
      )
      .eq('id', args.conversationId)
      .maybeSingle();
    if (!conv) return null;

    let ai: RoutingAiState = {
      autoReplyOn: false,
      maxRepliesPerConversation: 0,
      hasAutoResponders: false,
    };
    try {
      const config = await loadAiConfig(db, args.accountId);
      if (config?.autoReplyEnabled) {
        const { data: responders } = await db
          .from('automations')
          .select('id')
          .eq('account_id', args.accountId)
          .eq('is_active', true)
          .in('trigger_type', ['new_message_received', 'keyword_match'])
          .limit(1);
        ai = {
          autoReplyOn: true,
          maxRepliesPerConversation: config.autoReplyMaxPerConversation,
          hasAutoResponders: Array.isArray(responders) && responders.length > 0,
        };
      }
    } catch {
      // Undecryptable AI key = AI can't answer, so a human should.
    }

    const decision = needsHumanRouting(
      {
        assignedAgentId: conv.assigned_agent_id ?? null,
        status: conv.status,
        aiAutoreplyDisabled: Boolean(conv.ai_autoreply_disabled),
        aiReplyCount: conv.ai_reply_count ?? 0,
      },
      ai
    );
    if (!decision) return null;

    const { data: picked, error } = await db.rpc('route_conversation', {
      p_conversation_id: args.conversationId,
    });
    if (error) {
      console.error('[routing] route_conversation failed:', error.message);
      return null;
    }
    return typeof picked === 'string' ? picked : null;
  } catch (err) {
    console.error('[routing] auto-route failed:', err);
    return null;
  }
}
