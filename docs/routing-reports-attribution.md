# Auto-routing, activity log, reports and lead-source tracking

Migration `071_routing_activity_attribution.sql` adds four connected features.

## 1. Auto-routing to agents

**Settings → Inbox → Auto-routing to agents.** One setting replaces a per-flow
"assign agent" step: whenever a conversation needs a person, it is assigned to a
teammate automatically.

A conversation is routed after each inbound message when it has no owner, is not
closed, is not being driven by a flow, and the AI is not going to keep answering
it, which means one of these is true:

- the AI handed off (`ai_autoreply_disabled`),
- the AI used up its per-conversation reply cap,
- AI auto-reply is off, or stands down because message automations exist.

The strategies are **Off**, which is the default and keeps the previous behaviour,
**Take turns** (round-robin), and **Least busy** (fewest open conversations, with
round-robin breaking ties). The options are:

- **Only online teammates**: requires a heartbeat in the last 75 s with status `online`.
- **Max open chats per teammate**: teammates at the cap are skipped.
- **Who gets chats**: stored as `accounts.routing_excluded_ids`.

If nobody is eligible, the conversation waits in the shared queue as before. An
explicit `ai_configs.handoff_agent_id` still wins, because it is applied first.

The `route_conversation(uuid)` RPC is service-role only. It locks the account row,
so concurrent inbounds cannot hand two conversations to the same "next" agent.

## 2. Activity log

`conversation_events` is written only by a trigger on `conversations`, so every
code path is recorded the same way: inbox, API, automations, flows and routing.
The trigger records these events:

| event         | when                                           |
| ------------- | ---------------------------------------------- |
| `assigned`    | assignee set or changed (`from_agent_id` in metadata) |
| `auto_routed` | assignee set by `route_conversation` (`strategy` in metadata) |
| `unassigned`  | assignee cleared                               |
| `ai_handoff`  | `ai_handoff_summary` set                       |
| `closed`      | status → closed (`agent_id` = owner at the time) |
| `reopened`    | status closed → open/pending                   |

Members can read their account's events. Clients cannot write them.

## 3. Reports & insights (`/reports`)

`agent_performance_report(from, to)` returns these figures for each member:

- conversations assigned and auto-assigned, and conversations closed and reopened,
- replies sent and conversations open now,
- **pickup time**: the median time from assignment to that agent's first reply,
- **time to close**: the median time from the agent's first assignment to the close,
- deals won and revenue, taken from `deals.assigned_to`, or from the conversation's assignee when that is empty.

It also returns AI totals: AI replies, conversations the AI answered, handoffs,
and conversations resolved without a human.

`attribution_report(from, to)` returns leads, deals won, revenue and clicks per
source channel, per tracking link, and for the top campaigns. The page turns both
reports into rule-based insights (`buildInsights` in `src/lib/reports/reports.ts`)
and can export the agent table as CSV.

## 4. Lead-source tracking

**Tracking links** (Reports → Tracking links → New link) are public URLs of the
form `/l/<slug>`. Opening one does three things:

1. It logs a click. Clicks are rate-limited per visitor and link, and only the referrer host is kept.
2. It redirects to `https://wa.me/<number>?text=<message> (ref:XXXXXX)`.
3. When the first message carrying that ref code arrives, it stamps the contact's
   `acquisition_channel`, `acquisition_campaign` and `tracking_link_id`.

A Meta **Click-to-WhatsApp** referral is the other signal. An ad maps to `meta_ads`
with the ad headline as the campaign. An organic post maps to `instagram` or
`facebook`, depending on its URL. Attribution is first-touch only, and a contact
with no signal is reported as **Direct / unknown**.

Set `NEXT_PUBLIC_SITE_URL` so that copied links use your public domain.

## Tests

- Unit tests: `src/lib/{routing,attribution,reports}/*.test.ts`
- Database behaviour: `supabase/ci/routing-attribution-checks.sql`, which the Migrations workflow runs
