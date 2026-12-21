// ============================================================
// Public API authentication — resolve a request's API key into an
// account context.
//
// This is the machine-to-machine counterpart of `getCurrentAccount`
// (cookie session → account). Where the dashboard authenticates a
// human via Supabase cookies, the public API authenticates a caller
// via `Authorization: Bearer wacrm_live_…`.
//
// Calling convention — every `/api/v1` route does:
//
//   try {
//     const ctx = await requireApiKey(request, "messages:send");
//     // ctx.supabase   — service-role client (no user session exists)
//     // ctx.accountId  — the key's account; scope every query by it
//     // ctx.scopes     — granted scopes
//     // ctx.keyId      — for logging / the rate-limit bucket
//   } catch (err) {
//     return toApiErrorResponse(err);   // maps ApiError → envelope
//   }
//
// Why a service-role client: an API caller has no Supabase session,
// so there's no `auth.uid()` for RLS to match. The key lookup itself
// establishes the account; from there every downstream query MUST be
// explicitly filtered by `ctx.accountId` (the same discipline the
// dashboard's send route already follows). The key never escalates
// past its own account because the account is fixed at lookup time.
// ============================================================

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { supabaseAdmin } from '@/lib/flows/admin-client';
import { findActiveKeyByHash, touchLastUsed } from '@/lib/api-keys/store';
import { hashApiKey, looksLikeApiKey } from '@/lib/api-keys/keys';
import { hasScope, type ApiScope } from '@/lib/api-keys/scopes';
import { forbidden, rateLimited, unauthorized } from '@/lib/api/v1/respond';
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit';
import { isAccountRole, type AccountRole } from './roles';
import { scopesForRole } from './role-scopes';
import { isLimitedAgentVisibility } from './agent-visibility';

export interface ApiKeyContext {
  /**
   * Discriminant. `api_key` — a `wacrm_live_…` key (scripts,
   * integrations). `user_session` — a signed-in person's Supabase
   * access token (the mobile app); scopes then follow their role.
   */
  authType: 'api_key' | 'user_session';
  /**
   * Supabase client; scope every query by accountId. Service-role
   * (RLS-bypassing) for API keys and most user sessions. For an agent
   * whose account limits agents to their own chats, it acts as the user
   * so the database policies narrow results further.
   */
  supabase: SupabaseClient;
  /** The account this key belongs to. */
  accountId: string;
  /** The key row id — for audit logging. Null for user sessions. */
  keyId: string | null;
  /** The signed-in user (user sessions only). */
  userId: string | null;
  /** The user's account role (user sessions only). */
  role: AccountRole | null;
  /** Scopes granted to this key. */
  scopes: string[];
  /**
   * Who to record as the creator of rows this request makes: the user
   * who minted the key (null if later removed), or the signed-in user.
   */
  createdBy: string | null;
}

/**
 * Extract the bearer token from the `Authorization` header.
 * Tolerates the `Bearer ` prefix being absent (some clients send the
 * bare key) but requires the value to look like one of our keys.
 */
function extractKey(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const value = header.replace(/^\s*bearer\s+/i, '').trim();
  return value.length > 0 ? value : null;
}

/**
 * Authenticate a public-API request and (optionally) enforce a
 * single scope. Throws an `ApiError` (mapped to the envelope by
 * `toApiErrorResponse`) on any failure:
 *
 *   401 unauthorized — no key, malformed, unknown, revoked, expired
 *   403 forbidden    — valid key without the required scope
 *   429 rate_limited — per-key budget exhausted
 *
 * On success, bumps `last_used_at` (fire-and-forget) and returns the
 * account context.
 */
export async function requireApiKey(
  request: Request,
  scope?: ApiScope
): Promise<ApiKeyContext> {
  const presented = extractKey(request);
  if (!presented) {
    throw unauthorized();
  }
  if (!looksLikeApiKey(presented)) {
    if (looksLikeJwt(presented) && userTokensAllowed()) {
      return requireUserSession(presented, scope);
    }
    throw unauthorized();
  }

  const row = await findActiveKeyByHash(hashApiKey(presented));
  if (!row) {
    // Covers unknown, revoked, and expired keys alike — we don't
    // distinguish them on the wire so a probe can't learn whether a
    // key ever existed.
    throw unauthorized();
  }

  // Rate-limit per key, before the scope check, so an unauthorized-
  // scope caller still can't hammer the endpoint for free.
  const limit = checkRateLimit(`apikey:${row.id}`, RATE_LIMITS.publicApi);
  if (!limit.success) {
    throw rateLimited(limit);
  }

  if (scope && !hasScope(row.scopes, scope)) {
    throw forbidden(`This API key is missing the '${scope}' scope`);
  }

  touchLastUsed(row.id, row.account_id);

  return {
    authType: 'api_key',
    supabase: supabaseAdmin(),
    accountId: row.account_id,
    keyId: row.id,
    userId: null,
    role: null,
    scopes: row.scopes,
    createdBy: row.created_by,
  };
}

// ------------------------------------------------------------
// User-session auth (mobile app)
// ------------------------------------------------------------

/** A Supabase access token is a three-part JWT. */
export function looksLikeJwt(value: string): boolean {
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value);
}

/**
 * On by default; set `API_ALLOW_USER_TOKENS=false` to accept API keys
 * only (e.g. an instance with no mobile app).
 */
function userTokensAllowed(): boolean {
  return (process.env.API_ALLOW_USER_TOKENS ?? 'true').toLowerCase() !== 'false';
}

/**
 * Authenticate a person by their Supabase access token. The token is
 * verified by Supabase Auth (signature, expiry, revoked session), then
 * the profile fixes the account and role. Scopes come from the role,
 * so an agent on the phone can do what an agent can do on the web.
 */
/** A Supabase client that acts as the signed-in user, so RLS applies. */
function userScopedClient(token: string): SupabaseClient {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    }
  );
}

async function requireUserSession(
  token: string,
  scope?: ApiScope
): Promise<ApiKeyContext> {
  const admin = supabaseAdmin();
  const { data, error } = await admin.auth.getUser(token);
  const user = data?.user;
  if (error || !user) {
    throw unauthorized();
  }

  const limit = checkRateLimit(`user:${user.id}`, RATE_LIMITS.publicApi);
  if (!limit.success) {
    throw rateLimited(limit);
  }

  const { data: profile, error: profileErr } = await admin
    .from('profiles')
    .select('account_id, account_role')
    .eq('user_id', user.id)
    .maybeSingle();
  if (profileErr || !profile?.account_id || !isAccountRole(profile.account_role)) {
    throw unauthorized();
  }

  const scopes = scopesForRole(profile.account_role);
  if (scope && !hasScope(scopes, scope)) {
    throw forbidden(`Your role can't use '${scope}'`);
  }

  // An agent whose account limits them to their own chats must get the
  // same view on the phone as on the web. Every `/api/v1` route scopes
  // by account only, so for them we hand out a client that runs as the
  // user, and the database policies (migration 077) do the rest.
  let supabase: SupabaseClient = admin;
  if (profile.account_role === 'agent') {
    const { data: account } = await admin
      .from('accounts')
      .select('agent_visibility')
      .eq('id', profile.account_id)
      .maybeSingle();
    if (isLimitedAgentVisibility(account?.agent_visibility)) {
      supabase = userScopedClient(token);
    }
  }

  return {
    authType: 'user_session',
    supabase,
    accountId: profile.account_id,
    keyId: null,
    userId: user.id,
    role: profile.account_role,
    scopes,
    createdBy: user.id,
  };
}
