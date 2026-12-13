# Broadcast balance (wallet)

Meta charges for every WhatsApp **template** message (marketing,
utility, authentication) by recipient country. The broadcast wallet is
a prepaid balance per account that pays for those messages, so a CRM
operator can resell broadcasts to clients and clients see exactly what
each send costs.

## How it works

1. **Rate card** — `message_rates` holds Meta's price per message by
   calling-code prefix and category (longest prefix wins, `*` is the
   fallback). Seeded with Indonesia's 2026 IDR prices; update rows when
   Meta publishes a new rate card (new row with a later
   `effective_from`, old rows stay for history).
2. **Hold** — before a broadcast batch is sent, its estimated cost is
   held from the balance (`wallet_hold`).
3. **Settle** — after sending, the hold is settled to the messages that
   actually went out; the rest returns to the balance (`wallet_settle`).
   Resumed broadcasts are charged after the fact (`wallet_charge`).
4. **Top-up** — an admin picks an amount in *Settings → Broadcast
   balance*; the server creates a Xendit invoice and opens Xendit's
   payment page (bank transfer / VA, QRIS, e-wallets, cards). Xendit's
   webhook credits the wallet once (`wallet_credit_topup`, idempotent).
5. **Ledger** — every change is a row in `wallet_transactions` with the
   balance after it.

All balance changes run in SECURITY DEFINER functions with the wallet
row locked; members can only read their account's wallet.

Meta itself is still paid by the payment method on the WhatsApp
Business Account in Meta Business Manager (or your BSP/Tech Provider
credit line). The wallet is what *your clients* prepay you.

## Configuration

| Variable | Meaning |
| --- | --- |
| `BILLING_MODE` | `off` (default, nothing charged), `track` (charge, never block), `prepaid` (block a send the balance can't cover) |
| `BILLING_CURRENCY` | Wallet currency, default `IDR` (rates must exist in it) |
| `BILLING_MARKUP_PERCENT` | Your margin on top of Meta's price, e.g. `15` |
| `XENDIT_SECRET_KEY` | Xendit secret API key; enables online top-up |
| `XENDIT_CALLBACK_TOKEN` | Xendit webhook verification token |

Xendit dashboard → Settings → Webhooks → **Invoices paid**: set the URL
to `https://<your-domain>/api/billing/webhooks/xendit`.

## Manual top-up / corrections

For a bank transfer received outside Xendit, run in the SQL editor:

```sql
select public.wallet_adjust('<account_id>', 500000, 'BCA transfer 13 Dec');
```

## API

- `GET /api/billing/wallet` — balance, ledger, pending top-ups, rates.
- `POST /api/billing/topup` `{ "amount": 500000 }` — admins; returns
  `checkoutUrl`.
- Broadcast sends return **402** `insufficient_balance` (with `required`
  and `balance`) in `prepaid` mode when the balance is too low.
