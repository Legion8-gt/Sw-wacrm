"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, ExternalLink, Loader2, Wallet } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { APP_FORMAT_LOCALE } from "@/lib/i18n/format-locale";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { SettingsPanelHead } from "./settings-panel-head";

interface WalletData {
  mode: "off" | "track" | "prepaid";
  currency: string;
  balance: number;
  lowBalanceThreshold: number;
  transactions: {
    id: string;
    kind: "topup" | "hold" | "broadcast" | "refund" | "adjustment";
    status: string;
    amount: number;
    quantity: number | null;
    note: string | null;
    created_at: string;
  }[];
  topups: {
    id: string;
    amount: number;
    status: string;
    checkout_url: string | null;
    created_at: string;
  }[];
  rates: {
    market?: string;
    calling_prefix: string;
    category: "marketing" | "utility" | "authentication" | "service";
    price: number;
  }[];
  topup: { enabled: boolean; min: number; max: number };
}

const PRESETS = [100_000, 250_000, 500_000, 1_000_000];
const CATEGORIES = ["marketing", "utility", "authentication", "service"] as const;

/**
 * Settings → Broadcast balance. Shows the prepaid wallet that pays
 * Meta's per-message fees, starts top-ups (Xendit hosted checkout),
 * and lists the rate card and recent ledger. Server side: migration
 * 073 + src/lib/billing.
 */
export function BillingSettings() {
  const t = useTranslations("Settings.billing");
  const { canEditSettings } = useAuth();
  const [data, setData] = useState<WalletData | null>(null);
  const [error, setError] = useState(false);
  const [custom, setCustom] = useState("");
  const [starting, setStarting] = useState<number | null>(null);

  const load = useCallback(async () => {
    setError(false);
    try {
      const res = await fetch("/api/billing/wallet");
      if (!res.ok) throw new Error(String(res.status));
      setData(await res.json());
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Back from the payment page (?topup=done).
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("topup") === "done") {
      toast.info(t("topupDone"));
    }
  }, [t]);

  const money = useCallback(
    (n: number) =>
      new Intl.NumberFormat(APP_FORMAT_LOCALE, {
        style: "currency",
        currency: data?.currency ?? "IDR",
        maximumFractionDigits: n % 1 === 0 ? 0 : 2,
      }).format(n),
    [data?.currency],
  );

  async function topUp(amount: number) {
    setStarting(amount);
    try {
      const res = await fetch("/api/billing/topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.checkoutUrl) {
        toast.error(t("topupFailed"), { description: body.error });
        return;
      }
      toast.success(t("redirecting"));
      window.location.assign(body.checkoutUrl);
    } finally {
      setStarting(null);
    }
  }

  if (error) {
    return (
      <section className="max-w-3xl">
        <SettingsPanelHead title={t("title")} description={t("description")} />
        <Card>
          <CardContent className="flex items-center justify-between gap-3 py-6">
            <p className="text-sm text-muted-foreground">{t("loadFailed")}</p>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              {t("retry")}
            </Button>
          </CardContent>
        </Card>
      </section>
    );
  }

  if (!data) {
    return (
      <section className="max-w-3xl">
        <SettingsPanelHead title={t("title")} description={t("description")} />
        <div className="flex justify-center py-12">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      </section>
    );
  }

  const low = data.mode !== "off" && data.balance < data.lowBalanceThreshold;
  const customAmount = Number(custom.replace(/\D/g, ""));
  const customValid =
    Number.isInteger(customAmount) &&
    customAmount >= data.topup.min &&
    customAmount <= data.topup.max;
  const canTopUp = canEditSettings && data.topup.enabled;
  const pending = data.topups.filter((tp) => tp.status === "pending" && tp.checkout_url);

  // One row per country prefix, one column per category.
  const prefixes = [...new Set(data.rates.map((r) => r.calling_prefix))];
  const priceOf = (prefix: string, cat: string) =>
    data.rates.find((r) => r.calling_prefix === prefix && r.category === cat)?.price;

  return (
    <section className="max-w-3xl animate-in fade-in-50 duration-200">
      <SettingsPanelHead title={t("title")} description={t("description")} />

      <div className="grid gap-4">
        {/* Balance */}
        <Card className="overflow-hidden">
          <CardContent className="flex flex-col gap-4 py-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4">
              <div className="flex size-12 items-center justify-center rounded-xl bg-primary-soft text-primary">
                <Wallet className="size-6" />
              </div>
              <div>
                <p className="text-sm text-muted-foreground">{t("balance")}</p>
                <p
                  className={cn(
                    "text-3xl font-semibold tracking-tight tabular-nums",
                    data.balance < 0 ? "text-destructive" : "text-foreground",
                  )}
                >
                  {money(data.balance)}
                </p>
              </div>
            </div>
            <p className="max-w-xs text-sm text-muted-foreground">
              {t(data.mode === "off" ? "modeOff" : data.mode === "track" ? "modeTrack" : "modePrepaid")}
            </p>
          </CardContent>
          {low && (
            <div className="flex items-center gap-2 border-t border-border bg-primary-soft px-6 py-3 text-sm text-foreground">
              <AlertTriangle className="size-4 text-primary" />
              {t("lowBalance")}
            </div>
          )}
        </Card>

        {/* Top up */}
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t("topupTitle")}</CardTitle>
            <CardDescription>
              {!canEditSettings
                ? t("topupAdminOnly")
                : data.topup.enabled
                  ? t("topupDesc")
                  : t("topupDisabled")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {PRESETS.map((amount) => (
                <Button
                  key={amount}
                  variant="outline"
                  className="h-12 text-base tabular-nums"
                  disabled={!canTopUp || starting !== null}
                  onClick={() => void topUp(amount)}
                >
                  {starting === amount ? <Loader2 className="size-4 animate-spin" /> : money(amount)}
                </Button>
              ))}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
              <div className="flex-1">
                <Input
                  inputMode="numeric"
                  placeholder={t("customAmount")}
                  value={custom}
                  disabled={!canTopUp}
                  onChange={(e) => setCustom(e.target.value)}
                  aria-label={t("customAmount")}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("amountRange", { min: money(data.topup.min), max: money(data.topup.max) })}
                </p>
              </div>
              <Button
                disabled={!canTopUp || !customValid || starting !== null}
                onClick={() => void topUp(customAmount)}
              >
                {t("topupButton", { amount: customValid ? money(customAmount) : "" })}
              </Button>
            </div>
            {pending.length > 0 && (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {pending.map((tp) => (
                  <li key={tp.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="text-muted-foreground">
                      {t("pendingTopup")} · <span className="tabular-nums text-foreground">{money(tp.amount)}</span>
                    </span>
                    <a
                      href={tp.checkout_url!}
                      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                    >
                      {t("payNow")} <ExternalLink className="size-3.5" />
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Rates */}
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t("ratesTitle")}</CardTitle>
            <CardDescription>{t("ratesDesc")}</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">{t("country")}</th>
                  {CATEGORIES.map((c) => (
                    <th key={c} className="py-2 pr-3 text-right font-medium">
                      {t(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {prefixes.map((prefix) => {
                  const market = data.rates.find((r) => r.calling_prefix === prefix)?.market;
                  return (
                    <tr key={prefix} className="border-t border-border">
                      <td className="py-2 pr-3 text-foreground">
                        {prefix === "*" ? t("otherCountries") : `${market ?? ""} +${prefix}`}
                      </td>
                      {CATEGORIES.map((c) => {
                        const p = priceOf(prefix, c);
                        return (
                          <td key={c} className="py-2 pr-3 text-right tabular-nums text-foreground">
                            {p === undefined ? "—" : money(p)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>

        {/* History */}
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t("historyTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            {data.transactions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noHistory")}</p>
            ) : (
              <ul className="divide-y divide-border">
                {data.transactions.map((tx) => (
                  <li key={tx.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                    <div className="min-w-0">
                      <p className="text-foreground">
                        {t(`kind_${tx.kind}`)}
                        {tx.quantity ? (
                          <span className="text-muted-foreground"> · {t("messages", { count: tx.quantity })}</span>
                        ) : null}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {new Date(tx.created_at).toLocaleString(APP_FORMAT_LOCALE)}
                        {tx.note ? ` · ${tx.note}` : ""}
                      </p>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 font-medium tabular-nums",
                        tx.amount > 0 ? "text-status-good" : "text-foreground",
                      )}
                    >
                      {tx.amount > 0 ? "+" : ""}
                      {money(tx.amount)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
