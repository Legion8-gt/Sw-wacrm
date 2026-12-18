// ============================================================
// Role → API scopes, for callers that sign in as a person.
//
// API keys carry explicit scopes. A signed-in user calling `/api/v1`
// with their Supabase access token (the future mobile app) has no key,
// so their capabilities come from their account role instead — the same
// lines the dashboard draws:
//
//   viewer — read only (no reports)
//   agent  — read + send messages + edit contacts + move deals
//   admin  — everything, including broadcasts, webhooks and reports
//   owner  — same as admin
// ============================================================

import { API_SCOPES, type ApiScope } from '@/lib/api-keys/scopes';
import type { AccountRole } from './roles';

const READ: ApiScope[] = [
  'messages:read',
  'contacts:read',
  'conversations:read',
  'pipelines:read',
];
const AGENT: ApiScope[] = [
  ...READ,
  'messages:send',
  'contacts:write',
  'pipelines:write',
];

export function scopesForRole(role: AccountRole): ApiScope[] {
  switch (role) {
    case 'viewer':
      return [...READ];
    case 'agent':
      return [...AGENT];
    case 'admin':
    case 'owner':
      return [...API_SCOPES];
  }
}
