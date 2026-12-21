# Roles and what agents can see

Every member of an account has one role:

| Role   | Can do                                                                 |
| ------ | ---------------------------------------------------------------------- |
| owner  | everything, including billing, transferring and deleting the account   |
| admin  | everything except the owner-only actions; manages members and settings |
| agent  | answers chats, edits contacts, moves deals, sends broadcasts           |
| viewer | read only                                                              |

## Agents see only their own chats

**Settings → Members → What agents can see** (migration
`077_agent_chat_visibility.sql`, column `accounts.agent_visibility`):

| Option                    | An agent sees                                          |
| ------------------------- | ------------------------------------------------------ |
| Only their own chats      | chats assigned to them (default)                       |
| Own chats + queue         | their chats plus unassigned ones, so they can claim    |
| All chats                 | every chat in the account (the behaviour before 077)   |

Owners, admins and viewers always see everything.

For a limited agent:

- **Conversations and messages**: only the visible chats. Reactions and the
  activity log follow the chat.
- **Contacts**: a contact is visible when it has a chat they can see, a deal
  assigned to them, or they created it. Tags, notes, custom fields and channel
  identities follow the contact. Broadcast recipient lists show only visible
  contacts.
- **Deals**: assigned to them, created by them, or the contact is visible.
- **Dashboard and Reports**: computed over the rows they can see. The team table
  in Reports shows only their own row.
- **Mobile app / `/api/v1` with a user token**: the same limits. API keys are
  account-level and are not affected.
- A chat they open themselves (Contact → Send) is assigned to them.
- They can hand a chat to a teammate or back to the AI; it then leaves their
  view. The inbox does this through `assign_conversation()`, because Postgres
  checks the read policy against the updated row and a plain `UPDATE` would be
  refused once the chat belongs to someone else.

If auto-routing is **Off** and agents are limited to their own chats, new chats
wait unassigned and only admins see them until someone assigns them. Settings
warns about this. Turn on auto-routing (Settings → Inbox) or pick "Own chats +
queue".

### How it is enforced

The rule lives in the database, so every client gets it: web, realtime,
mobile.

- `caller_chat_scope(account)` returns `all` or the account's setting for the
  caller, and `can_view_conversation`, `can_view_contact` and `can_view_deal`
  are used by the row-level security policies.
- The dashboard and report RPCs are `SECURITY DEFINER` and would bypass those
  policies. For a limited agent they call a `*_scoped` copy owned by the
  `wacrm_scoped_reader` role, which has a signed-in user's rights and no
  `BYPASSRLS`, so the same SQL only sees that agent's rows.

If a migration changes `dashboard_overview_full`, `report_daily_trend_full`,
`attribution_report_for_account` or `agent_performance_report_for_account`, run
`SELECT public.refresh_scoped_report_copies();` at the end of it so the scoped
copies match.

`supabase/ci/agent-visibility-checks.sql` covers these rules in CI.
