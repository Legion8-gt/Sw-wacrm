import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { generateApiKey } from "@/lib/api-keys/keys";
import type { ApiKeyRow } from "@/lib/api-keys/store";
import { ApiError } from "@/lib/api/v1/respond";
import { __resetRateLimitForTests, RATE_LIMITS } from "@/lib/rate-limit";

// Mock the service-role client factory — requireApiKey only stashes
// the returned client in the context; tests never call through it.
// User-session auth calls auth.getUser and reads the profile, so the
// mock exposes just those two paths.
const getUser = vi.fn();
const profileResult = vi.fn();
const accountResult = vi.fn();
vi.mock("@/lib/flows/admin-client", () => ({
  supabaseAdmin: () => ({
    __isMockAdminClient: true,
    auth: { getUser: (jwt: string) => getUser(jwt) },
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            table === "accounts" ? accountResult() : profileResult(),
        }),
      }),
    }),
  }),
}));

// The user-scoped client for limited agents. Only its construction
// matters here.
const createClient = vi.fn<(...args: unknown[]) => unknown>(() => ({
  __isUserClient: true,
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => createClient(...args),
}));

// Mock the store so we control which row a hash resolves to.
const findActiveKeyByHash = vi.fn<(hash: string) => Promise<ApiKeyRow | null>>();
const touchLastUsed = vi.fn();
vi.mock("@/lib/api-keys/store", () => ({
  findActiveKeyByHash: (hash: string) => findActiveKeyByHash(hash),
  touchLastUsed: (id: string, accountId: string) => touchLastUsed(id, accountId),
}));

// Import AFTER the mocks are registered.
const { requireApiKey } = await import("./api-context");

const KEY = generateApiKey().plaintext;

function reqWith(authHeader?: string): Request {
  return new Request("https://crm.example.com/api/v1/me", {
    headers: authHeader ? { authorization: authHeader } : {},
  });
}

function row(overrides: Partial<ApiKeyRow> = {}): ApiKeyRow {
  return {
    id: "key-1",
    account_id: "acct-1",
    created_by: "user-1",
    name: "Test key",
    scopes: ["messages:send"],
    expires_at: null,
    revoked_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  __resetRateLimitForTests();
  findActiveKeyByHash.mockReset();
  touchLastUsed.mockReset();
  getUser.mockReset();
  profileResult.mockReset();
  accountResult.mockReset();
  accountResult.mockResolvedValue({ data: { agent_visibility: "all" }, error: null });
  createClient.mockClear();
  delete process.env.API_ALLOW_USER_TOKENS;
});

afterEach(() => {
  __resetRateLimitForTests();
});

async function expectApiError(p: Promise<unknown>, code: string, status: number) {
  await expect(p).rejects.toBeInstanceOf(ApiError);
  await p.catch((e: unknown) => {
    const err = e as ApiError;
    expect(err.code).toBe(code);
    expect(err.status).toBe(status);
  });
}

describe("requireApiKey", () => {
  it("401s when no Authorization header is present", async () => {
    await expectApiError(requireApiKey(reqWith()), "unauthorized", 401);
    expect(findActiveKeyByHash).not.toHaveBeenCalled();
  });

  it("401s on a token that doesn't look like a wacrm key", async () => {
    await expectApiError(
      requireApiKey(reqWith("Bearer some-invite-token")),
      "unauthorized",
      401,
    );
    expect(findActiveKeyByHash).not.toHaveBeenCalled();
  });

  it("401s when the key is unknown / revoked / expired (store returns null)", async () => {
    findActiveKeyByHash.mockResolvedValue(null);
    await expectApiError(
      requireApiKey(reqWith(`Bearer ${KEY}`)),
      "unauthorized",
      401,
    );
  });

  it("returns a context for a valid key with no scope required", async () => {
    findActiveKeyByHash.mockResolvedValue(row());
    const ctx = await requireApiKey(reqWith(`Bearer ${KEY}`));
    expect(ctx.authType).toBe("api_key");
    expect(ctx.accountId).toBe("acct-1");
    expect(ctx.keyId).toBe("key-1");
    expect(ctx.scopes).toEqual(["messages:send"]);
    expect(touchLastUsed).toHaveBeenCalledWith("key-1", "acct-1");
  });

  it("accepts a bare key without the 'Bearer ' prefix", async () => {
    findActiveKeyByHash.mockResolvedValue(row());
    const ctx = await requireApiKey(reqWith(KEY));
    expect(ctx.accountId).toBe("acct-1");
  });

  it("accepts the Bearer scheme in any letter case", async () => {
    findActiveKeyByHash.mockResolvedValue(row());
    for (const scheme of ["bearer", "BEARER", "BeArEr"]) {
      const ctx = await requireApiKey(reqWith(`${scheme} ${KEY}`));
      expect(ctx.accountId).toBe("acct-1");
    }
    expect(findActiveKeyByHash).toHaveBeenCalledTimes(3);
  });

  it("propagates a store outage instead of reporting an invalid key", async () => {
    findActiveKeyByHash.mockRejectedValue(
      new ApiError("unavailable", "API key verification is temporarily unavailable", 503),
    );
    await expectApiError(
      requireApiKey(reqWith(`Bearer ${KEY}`)),
      "unavailable",
      503,
    );
  });

  it("403s when the key lacks the required scope", async () => {
    findActiveKeyByHash.mockResolvedValue(row({ scopes: ["contacts:read"] }));
    await expectApiError(
      requireApiKey(reqWith(`Bearer ${KEY}`), "messages:send"),
      "forbidden",
      403,
    );
  });

  it("passes when the key has the required scope", async () => {
    findActiveKeyByHash.mockResolvedValue(row({ scopes: ["messages:send"] }));
    const ctx = await requireApiKey(reqWith(`Bearer ${KEY}`), "messages:send");
    expect(ctx.accountId).toBe("acct-1");
  });

  it("429s once the per-key budget is exhausted", async () => {
    findActiveKeyByHash.mockResolvedValue(row());
    // Burn the whole window.
    for (let i = 0; i < RATE_LIMITS.publicApi.limit; i++) {
      await requireApiKey(reqWith(`Bearer ${KEY}`));
    }
    await expectApiError(
      requireApiKey(reqWith(`Bearer ${KEY}`)),
      "rate_limited",
      429,
    );
  });
});

describe("requireApiKey with a signed-in user's token (mobile)", () => {
  const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJl";

  function signedIn(role: string | null, accountId: string | null = "acct-9") {
    getUser.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
    profileResult.mockResolvedValue({
      data: accountId ? { account_id: accountId, account_role: role } : null,
      error: null,
    });
  }

  it("resolves the account and role from the profile", async () => {
    signedIn("agent");
    const ctx = await requireApiKey(reqWith(`Bearer ${JWT}`));
    expect(getUser).toHaveBeenCalledWith(JWT);
    expect(ctx.authType).toBe("user_session");
    expect(ctx.accountId).toBe("acct-9");
    expect(ctx.userId).toBe("user-1");
    expect(ctx.role).toBe("agent");
    expect(ctx.keyId).toBeNull();
    expect(ctx.createdBy).toBe("user-1");
    expect(ctx.scopes).toContain("messages:send");
    expect(findActiveKeyByHash).not.toHaveBeenCalled();
  });

  it("401s when Supabase rejects the token", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: new Error("bad jwt") });
    await expectApiError(requireApiKey(reqWith(`Bearer ${JWT}`)), "unauthorized", 401);
  });

  it("401s when the user has no account", async () => {
    signedIn(null, null);
    await expectApiError(requireApiKey(reqWith(`Bearer ${JWT}`)), "unauthorized", 401);
  });

  it("403s when the role doesn't grant the scope", async () => {
    signedIn("viewer");
    await expectApiError(
      requireApiKey(reqWith(`Bearer ${JWT}`), "messages:send"),
      "forbidden",
      403,
    );
  });

  it("lets admins broadcast", async () => {
    signedIn("admin");
    const ctx = await requireApiKey(reqWith(`Bearer ${JWT}`), "broadcasts:send");
    expect(ctx.role).toBe("admin");
  });

  it("gives a limited agent a client that acts as them", async () => {
    signedIn("agent");
    accountResult.mockResolvedValue({ data: { agent_visibility: "own" }, error: null });
    const ctx = await requireApiKey(reqWith(`Bearer ${JWT}`));
    expect(ctx.supabase).toEqual({ __isUserClient: true });
    expect(createClient).toHaveBeenCalledTimes(1);
    const options = createClient.mock.calls[0][2] as {
      global: { headers: Record<string, string> };
    };
    expect(options.global.headers.Authorization).toBe(`Bearer ${JWT}`);
  });

  it("treats an unreadable visibility setting as limited", async () => {
    signedIn("agent");
    accountResult.mockResolvedValue({ data: null, error: null });
    const ctx = await requireApiKey(reqWith(`Bearer ${JWT}`));
    expect(ctx.supabase).toEqual({ __isUserClient: true });
  });

  it("keeps the service client when agents may see every chat", async () => {
    signedIn("agent");
    const ctx = await requireApiKey(reqWith(`Bearer ${JWT}`));
    expect(ctx.supabase).toMatchObject({ __isMockAdminClient: true });
    expect(createClient).not.toHaveBeenCalled();
  });

  it("never limits admins", async () => {
    signedIn("admin");
    accountResult.mockResolvedValue({ data: { agent_visibility: "own" }, error: null });
    const ctx = await requireApiKey(reqWith(`Bearer ${JWT}`));
    expect(ctx.supabase).toMatchObject({ __isMockAdminClient: true });
  });

  it("can be switched off with API_ALLOW_USER_TOKENS=false", async () => {
    process.env.API_ALLOW_USER_TOKENS = "false";
    signedIn("admin");
    await expectApiError(requireApiKey(reqWith(`Bearer ${JWT}`)), "unauthorized", 401);
    expect(getUser).not.toHaveBeenCalled();
  });
});
