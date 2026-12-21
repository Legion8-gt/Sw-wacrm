# Mobile app groundwork

The mobile app is **not built yet**. This page describes what the
server already provides so the app can be added later without backend
changes.

## Recommended stack

- **Expo (React Native + TypeScript)** for one codebase on Android and
  iOS. Expo push notifications need no Firebase/APNs code in the app.
- **Supabase JS** in the app for sign-in (email + password, same
  accounts as the web) and realtime updates.
- **`/api/v1`** (this repo) for every action: list conversations, read
  and send messages, contacts, broadcasts.

```
apps/mobile (future)            this repo
┌──────────────────────┐        ┌───────────────────────────────┐
│ Supabase Auth sign-in├──JWT──▶│ /api/v1/*  (user-token auth)  │
│ Screens: Inbox, Chat │        │   role → scopes, account-scoped│
│ Contacts, Reports    │        │ /api/v1/devices (push tokens) │
│ Push (Expo)          │◀─push──│ mobile_devices table          │
└──────────────────────┘        └───────────────────────────────┘
```

## Authentication

The app signs the person in with Supabase Auth and sends the session's
access token to the API:

```
Authorization: Bearer <supabase access_token>
```

The server verifies the token with Supabase, looks up the person's
account and role, and grants scopes by role:

| Role         | Scopes                                                                |
| ------------ | --------------------------------------------------------------------- |
| viewer       | `messages:read`, `contacts:read`, `conversations:read`                |
| agent        | viewer + `messages:send`, `contacts:write`                            |
| admin, owner | every scope (adds `broadcasts:send`, `webhooks:manage`)               |

`GET /api/v1/me` returns `auth: "user_session"` and the user's id, role
and scopes, so the app can hide actions the person can't take.

An agent whose account limits agents to their own chats sees the same
chats, contacts and deals as on the web: their requests run as the user,
so the database policies apply. See [agent-access.md](./agent-access.md).

Refresh the token with Supabase JS before it expires (the SDK does this
automatically). To turn user tokens off on an instance, set
`API_ALLOW_USER_TOKENS=false`; API keys keep working either way.

## Push notifications

When the app starts, and whenever the OS issues a new token, it
registers the device:

```http
POST /api/v1/devices
Authorization: Bearer <access_token>
Content-Type: application/json

{
  "platform": "android",
  "push_token": "ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]",
  "device_name": "Samsung A54 Budi",
  "app_version": "1.0.0",
  "locale": "id-ID",
  "notify": true
}
```

- `push_provider` defaults to `expo`; `fcm` and `apns` are accepted for
  raw tokens if the app later drops Expo's push service.
- Registering the same token again updates the row (and moves it to the
  current user if someone else signed in on that phone).
- `GET /api/v1/devices` lists the person's devices.
- `DELETE /api/v1/devices` with `{ "push_token": "…" }` on sign-out.

Rows live in `mobile_devices` (migration 072). Devices belong to a
person, not an account, so they survive moving between accounts. To
notify an account's agents, join `profiles.user_id → mobile_devices`.

Next step when the app exists: send pushes for "conversation assigned to
you" (the same moment the web shows a notification) through
`https://exp.host/--/api/v2/push/send`.

## Screens to build first

1. Sign in.
2. Inbox: open/assigned conversations (`GET /api/v1/conversations`).
3. Chat: messages and reply (`GET/POST /api/v1/conversations/{id}/messages`).
4. Contact detail (`GET /api/v1/contacts/{id}`).
5. Reports summary (read-only).

Realtime: subscribe to `messages` and `conversations` changes with
Supabase Realtime using the same session; RLS limits rows to the
person's account.
