// ============================================================
// What an agent can see — mirrors `accounts.agent_visibility`
// (migration 077). The database enforces it; this file only names
// the options for the UI.
//
//   own                — chats assigned to them (default)
//   own_and_unassigned — their chats plus the unassigned queue
//   all                — every chat in the account
//
// Owners, admins and viewers always see everything.
// ============================================================

export const AGENT_VISIBILITY_OPTIONS = [
  'own',
  'own_and_unassigned',
  'all',
] as const;

export type AgentVisibility = (typeof AGENT_VISIBILITY_OPTIONS)[number];

export function isAgentVisibility(value: unknown): value is AgentVisibility {
  return (
    typeof value === 'string' &&
    (AGENT_VISIBILITY_OPTIONS as readonly string[]).includes(value)
  );
}

/**
 * True unless the account shares every chat with agents. Unknown or
 * missing values count as limited, so a misread never widens access.
 */
export function isLimitedAgentVisibility(value: unknown): boolean {
  return value !== 'all';
}
