# Omnichannel inbox

Besides WhatsApp, the inbox now receives and answers:

| Channel | What comes in | How it arrives | Reply goes out as |
|---|---|---|---|
| Website chat | Visitor messages | Widget POST (instant) | Chat bubble on the website (widget polls every 4 s) |
| Instagram DM | Direct messages | Meta webhook (instant) | Instagram DM (24-hour window) |
| Facebook Messenger | Page inbox messages | Meta webhook (instant) | Messenger message (24-hour window) |
| Instagram comments | Comments on your posts/reels | Meta webhook (instant) | Public reply under the comment |
| Facebook comments | Comments on Page posts | Meta webhook (instant) | Public reply under the comment |
| YouTube comments | Top-level comments on your videos | Polling (every 2–5 min) | Public reply in the comment thread |
| TikTok comments | Comments on your business videos | Polling (every 2–5 min) | Public reply to the comment |

Everything that already worked for WhatsApp works on every channel:
AI first reply and handoff, flows (private chats only), automations,
auto-routing, agent reports (they read `conversations`, whatever the
channel) and lead-source tracking (the first channel a contact used
becomes their source: `instagram`, `facebook`, `youtube`, `tiktok` or
`website`; a tracking-link ref code or `utm_campaign` still wins for the
campaign).

Replies on non-WhatsApp channels are **text only**. Templates, media and
button menus are WhatsApp features; a bot menu sent to another channel is
turned into a numbered text list automatically.

## For your clients: how they connect

Settings → **Channel**:

- **Website chat**: click *Buat widget*, copy the one-line `<script>`
  snippet, paste it before the closing `body` tag of the site (WordPress:
  a plugin such as *Insert Headers and Footers*). Colour, title, greeting,
  "ask name / WhatsApp number / email first" and an optional list of
  allowed domains are edited on the same card.
- **Instagram & Facebook**: click *Hubungkan Meta*, log in to Facebook,
  pick the Pages (the Instagram professional accounts linked to them come
  along). DMs and comments can be switched off per account.
- **YouTube**: click *Hubungkan YouTube*, log in with the Google account
  that owns the channel.
- **TikTok**: click *Hubungkan TikTok*, log in with the TikTok business
  account.

A Page/account can belong to only one CRM account at a time; connecting
one that another CRM account already owns is refused and reported.

## For you (the operator): one-time setup

Set these once on the server; every client then just clicks the buttons.
`NEXT_PUBLIC_SITE_URL` must be the public https URL, because the OAuth
redirect URIs below are built from it and must match exactly.

### 1. Meta (Instagram + Facebook)

You can reuse the Meta App you already use for WhatsApp.

1. developers.facebook.com → your app → add the **Messenger** and
   **Instagram** products (Instagram: "API setup with Facebook login").
2. **Facebook Login for Business** → Valid OAuth Redirect URIs:
   `https://YOUR-CRM/api/channels/meta/callback`
3. **Webhooks** (both the *Page* and the *Instagram* object):
   - Callback URL: `https://YOUR-CRM/api/channels/meta/webhook`
   - Verify token: the value of `META_CHANNELS_VERIFY_TOKEN`
   - Page fields: `messages`, `messaging_postbacks`, `feed`
   - Instagram fields: `messages`, `comments`
4. Env: `META_APP_ID`, `META_CHANNELS_VERIFY_TOKEN` (the app secret is
   read from `META_APP_SECRET`, or `META_CHANNELS_APP_SECRET` if the
   channels use a different app).
5. **App Review** (needed before clients outside your own Business can
   connect): `pages_show_list`, `pages_manage_metadata`, `pages_messaging`,
   `pages_read_engagement`, `pages_read_user_content`,
   `pages_manage_engagement`, `instagram_basic`,
   `instagram_manage_messages`, `instagram_manage_comments`,
   `business_management`. Until approved, only people with a role on the
   app (admins, developers, testers) can connect.

Requirements on the client's side: an Instagram **professional**
(Business/Creator) account linked to a Facebook Page, and in the
Instagram app *Settings → Messages → Allow access to messages* turned on.

### 2. YouTube

1. console.cloud.google.com → new project → enable **YouTube Data API v3**.
2. OAuth consent screen (External) with scope
   `https://www.googleapis.com/auth/youtube.force-ssl`.
3. Credentials → OAuth client ID (Web) → Authorized redirect URI
   `https://YOUR-CRM/api/channels/youtube/callback`.
4. Env: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
5. Google verification of the sensitive scope is needed before
   non-test users can connect.

Quota: listing comments costs 1 unit per call, each reply 50 units, out
of 10,000 units/day by default. Polling 25 channels every 3 minutes is
about 12,000 calls/day, so request more quota as you grow or poll less
often.

### 3. TikTok

1. business-api.tiktok.com/portal → create a developer app with the
   **TikTok Accounts** product (organic account management) and scopes
   `user.info.basic`, `user.info.username`, `video.list`, `comment.list`,
   `comment.list.manage`.
2. Redirect URI: `https://YOUR-CRM/api/channels/tiktok/callback`.
3. Env: `TIKTOK_APP_ID`, `TIKTOK_APP_SECRET`.
4. **DMs** need TikTok's separate *Business Messaging API* approval. It is
   business accounts only and not available for accounts registered in
   the EEA, Switzerland or the UK. It is not wired yet; the channel
   structure (`channels`, `contact_identities`, `tiktok` threads) is ready
   for it once you are approved.

The TikTok endpoint paths in `src/lib/channels/providers/tiktok.ts`
follow the API for Business v1.3 docs but **have not been tested against
a live app**. `TIKTOK_API_BASE` and `TIKTOK_AUTH_URL` override the base
URLs if your app's portal shows different ones.

### 4. Polling (YouTube + TikTok)

Call `GET /api/channels/poll` every 2–5 minutes with header
`x-cron-secret: $AUTOMATION_CRON_SECRET` (the same secret as the
automation and flow crons). The first poll imports only the last 24 hours
of comments.

## How it is built

- Migration `075_omnichannel.sql`: `channels` (connected accounts, tokens
  encrypted with `ENCRYPTION_KEY`, no browser access),
  `contact_identities` (a contact's id on each platform),
  `conversations.channel` (one thread per contact per channel; WhatsApp
  rows default to `whatsapp`) and `messages.metadata` (post id, comment
  id, page URL, UTM).
- `src/lib/channels/inbound.ts`: one inbound pipeline for every channel
  (contact → thread → idempotent insert → flows/automations → AI reply →
  routing → public webhook).
- `src/lib/channels/send.ts`: outbound per channel. The dashboard send
  route, the AI auto-reply and the flow/automation engines call it
  whenever a thread is not WhatsApp.
- `src/lib/channels/providers/*`: Meta, YouTube and TikTok API calls.
- `public/chat-widget.js` + `/api/channels/web/[key]/messages`: the
  website widget (no dependencies, Shadow DOM, rate limited, optional
  domain allow-list).

### Not done yet

- Media in/out for non-WhatsApp channels (inbound images from IG/FB DMs
  are stored as links; outbound is text only).
- TikTok DMs (needs Business Messaging approval, see above).
- Instagram "private reply" (DM a commenter from a comment).
- The public API's `POST /api/v1/messages` still addresses WhatsApp
  contacts by phone number.
