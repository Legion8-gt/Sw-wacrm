"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, Check, Copy, Loader2, Plug, Trash2 } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ChannelBadge } from "@/components/channels/channel-badge";
import type { ChannelType, ConversationChannel } from "@/lib/channels/types";
import { cn } from "@/lib/utils";
import { SettingsPanelHead } from "./settings-panel-head";

interface ChannelRow {
  id: string;
  type: ChannelType;
  external_id: string;
  name: string;
  username: string | null;
  config: Record<string, unknown>;
  status: "active" | "error" | "disconnected";
  last_error: string | null;
  last_polled_at: string | null;
}

interface ChannelsResponse {
  channels: ChannelRow[];
  providers: { meta: boolean; youtube: boolean; tiktok: boolean };
  origin: string;
}

const BADGE_FOR: Record<ChannelType, ConversationChannel> = {
  web: "web",
  instagram: "instagram",
  facebook: "facebook",
  youtube: "youtube_comment",
  tiktok: "tiktok",
};

/**
 * Settings → Channels. One place to connect every inbox source besides
 * WhatsApp: a copy-paste website widget, and one-click logins for Meta
 * (Instagram + Facebook), YouTube and TikTok. Server: migration 075 +
 * src/lib/channels. Operator setup: docs/omnichannel.md.
 */
export function ChannelsSettings() {
  const t = useTranslations("Channels.settings");
  const { canEditSettings } = useAuth();
  const [data, setData] = useState<ChannelsResponse | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch("/api/channels", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setData(await res.json());
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Result of an OAuth round trip (?connected=… / ?error=…).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const connected = q.get("connected");
    const error = q.get("error");
    const conflicts = q.get("conflicts");
    if (connected) toast.success(t("connectedToast", { count: Number(connected) || 1 }));
    if (conflicts) toast.warning(t("conflictToast", { names: conflicts }));
    if (error) {
      const known = [
        "meta_not_configured",
        "youtube_not_configured",
        "tiktok_not_configured",
        "invalid_state",
        "cancelled",
        "no_pages",
        "no_youtube_channel",
        "already_connected",
      ];
      toast.error(t(`errors.${known.includes(error) ? error : "generic"}`));
    }
    if (connected || error || conflicts) {
      q.delete("connected");
      q.delete("error");
      q.delete("conflicts");
      const rest = q.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
    }
  }, [t]);

  const byType = useMemo(() => {
    const m: Record<ChannelType, ChannelRow[]> = {
      web: [],
      instagram: [],
      facebook: [],
      youtube: [],
      tiktok: [],
    };
    for (const c of data?.channels ?? []) {
      if (c.status !== "disconnected") m[c.type].push(c);
    }
    return m;
  }, [data]);

  async function patch(id: string, body: Record<string, unknown>) {
    const res = await fetch(`/api/channels/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      toast.error(t("saveFailed"));
      return false;
    }
    await load();
    return true;
  }

  async function disconnect(c: ChannelRow) {
    if (!window.confirm(t("disconnectConfirm", { name: c.name }))) return;
    const res = await fetch(`/api/channels/${c.id}`, { method: "DELETE" });
    if (!res.ok) toast.error(t("saveFailed"));
    else toast.success(t("disconnected"));
    await load();
  }

  if (failed) {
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
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      </section>
    );
  }

  const readOnly = !canEditSettings;

  return (
    <section className="max-w-3xl space-y-4">
      <SettingsPanelHead title={t("title")} description={t("description")} />
      {readOnly && <p className="text-sm text-muted-foreground">{t("adminOnly")}</p>}

      <WebWidgetCard
        channel={byType.web[0] ?? null}
        origin={data.origin}
        readOnly={readOnly}
        onChanged={load}
        onPatch={patch}
      />

      <ProviderCard
        title={t("meta.title")}
        description={t("meta.description")}
        badges={["instagram", "facebook"]}
        configured={data.providers.meta}
        connectHref="/api/channels/meta/connect"
        connectLabel={t("meta.connect")}
        notConfigured={t("notConfigured", { provider: "Meta" })}
        readOnly={readOnly}
        rows={[...byType.instagram, ...byType.facebook]}
        toggles={["dm", "comments"]}
        onPatch={patch}
        onDisconnect={disconnect}
      />

      <ProviderCard
        title={t("youtube.title")}
        description={t("youtube.description")}
        badges={["youtube_comment"]}
        configured={data.providers.youtube}
        connectHref="/api/channels/youtube/connect"
        connectLabel={t("youtube.connect")}
        notConfigured={t("notConfigured", { provider: "Google" })}
        readOnly={readOnly}
        rows={byType.youtube}
        toggles={["comments"]}
        onPatch={patch}
        onDisconnect={disconnect}
      />

      <ProviderCard
        title={t("tiktok.title")}
        description={t("tiktok.description")}
        badges={["tiktok"]}
        configured={data.providers.tiktok}
        connectHref="/api/channels/tiktok/connect"
        connectLabel={t("tiktok.connect")}
        notConfigured={t("notConfigured", { provider: "TikTok" })}
        readOnly={readOnly}
        rows={byType.tiktok}
        toggles={["comments"]}
        onPatch={patch}
        onDisconnect={disconnect}
        footnote={t("tiktok.limits")}
      />
    </section>
  );
}

function ProviderCard(props: {
  title: string;
  description: string;
  badges: ConversationChannel[];
  configured: boolean;
  connectHref: string;
  connectLabel: string;
  notConfigured: string;
  readOnly: boolean;
  rows: ChannelRow[];
  toggles: ("dm" | "comments")[];
  onPatch: (id: string, body: Record<string, unknown>) => Promise<boolean>;
  onDisconnect: (c: ChannelRow) => void;
  footnote?: string;
}) {
  const t = useTranslations("Channels.settings");
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex -space-x-1.5 pt-0.5">
            {props.badges.map((b) => (
              <ChannelBadge key={b} channel={b} size="md" />
            ))}
          </div>
          <div className="min-w-0">
            <CardTitle className="text-base">{props.title}</CardTitle>
            <CardDescription className="mt-1">{props.description}</CardDescription>
          </div>
        </div>
        {props.configured && !props.readOnly && (
          <a
            href={props.connectHref}
            className={cn(buttonVariants({ size: "sm", variant: props.rows.length ? "outline" : "default" }), "shrink-0")}
          >
            <Plug className="mr-1.5 h-4 w-4" />
            {props.rows.length ? t("addMore") : props.connectLabel}
          </a>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {!props.configured && (
          <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">{props.notConfigured}</p>
        )}
        {props.rows.map((c) => (
          <div key={c.id} className="rounded-lg border border-border p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <ChannelBadge channel={BADGE_FOR[c.type]} size="sm" className="ring-0" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{c.name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {t(`types.${c.type}`)}
                    {c.username ? ` · @${c.username.replace(/^@/, "")}` : ""}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-[11px] font-medium",
                    c.status === "active"
                      ? "bg-emerald-500/10 text-emerald-600"
                      : "bg-red-500/10 text-red-600",
                  )}
                >
                  {t(`status.${c.status}`)}
                </span>
                {!props.readOnly && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-muted-foreground hover:text-red-600"
                    title={t("disconnect")}
                    onClick={() => props.onDisconnect(c)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>
            {c.status === "error" && c.last_error && (
              <p className="mt-2 flex items-start gap-1.5 text-xs text-red-600">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {t("errorHint", { error: c.last_error })}
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
              {props.toggles.map((k) => (
                <label key={k} className="flex items-center gap-2 text-sm text-foreground">
                  <Switch
                    checked={c.config?.[k] !== false}
                    disabled={props.readOnly}
                    onCheckedChange={(v) => void props.onPatch(c.id, { config: { [k]: v } })}
                  />
                  {t(`toggles.${k}`)}
                </label>
              ))}
            </div>
          </div>
        ))}
        {props.footnote && <p className="text-xs text-muted-foreground">{props.footnote}</p>}
      </CardContent>
    </Card>
  );
}

function WebWidgetCard({
  channel,
  origin,
  readOnly,
  onChanged,
  onPatch,
}: {
  channel: ChannelRow | null;
  origin: string;
  readOnly: boolean;
  onChanged: () => Promise<void>;
  onPatch: (id: string, body: Record<string, unknown>) => Promise<boolean>;
}) {
  const t = useTranslations("Channels.settings.web");
  const [creating, setCreating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const cfg = (channel?.config ?? {}) as Record<string, unknown>;
  const [title, setTitle] = useState(String(cfg.title ?? ""));
  const [greeting, setGreeting] = useState(String(cfg.greeting ?? ""));
  const [color, setColor] = useState(String(cfg.color ?? "#f97316"));
  const [domains, setDomains] = useState(
    Array.isArray(cfg.allowed_origins) ? (cfg.allowed_origins as string[]).join(", ") : "",
  );

  // Re-seed the form when the channel loads or changes.
  const channelKey = channel ? `${channel.id}:${JSON.stringify(channel.config)}` : "";
  const [seededFor, setSeededFor] = useState(channelKey);
  if (seededFor !== channelKey) {
    setSeededFor(channelKey);
    setTitle(String(cfg.title ?? ""));
    setGreeting(String(cfg.greeting ?? ""));
    setColor(String(cfg.color ?? "#f97316"));
    setDomains(Array.isArray(cfg.allowed_origins) ? (cfg.allowed_origins as string[]).join(", ") : "");
  }

  const snippet = channel
    ? `<script src="${origin}/chat-widget.js" data-key="${channel.external_id}" async></script>`
    : "";

  async function create() {
    setCreating(true);
    try {
      const res = await fetch("/api/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "web" }),
      });
      if (!res.ok) toast.error(t("createFailed"));
      await onChanged();
    } finally {
      setCreating(false);
    }
  }

  async function save() {
    if (!channel) return;
    setSaving(true);
    const ok = await onPatch(channel.id, {
      config: {
        title,
        greeting,
        color,
        allowed_origins: domains
          .split(/[\s,]+/)
          .map((d) => d.trim())
          .filter(Boolean),
      },
    });
    setSaving(false);
    if (ok) toast.success(t("saved"));
  }

  async function copy() {
    await navigator.clipboard.writeText(snippet);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="flex min-w-0 items-start gap-3">
          <ChannelBadge channel="web" size="md" />
          <div className="min-w-0">
            <CardTitle className="text-base">{t("title")}</CardTitle>
            <CardDescription className="mt-1">{t("description")}</CardDescription>
          </div>
        </div>
        {!channel && !readOnly && (
          <Button size="sm" onClick={() => void create()} disabled={creating} className="shrink-0">
            {creating ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Plug className="mr-1.5 h-4 w-4" />}
            {t("create")}
          </Button>
        )}
      </CardHeader>
      {channel && (
        <CardContent className="space-y-4">
          <div>
            <p className="mb-1.5 text-sm font-medium text-foreground">{t("step1")}</p>
            <div className="flex items-start gap-2">
              <code className="block min-w-0 flex-1 overflow-x-auto whitespace-pre rounded-md bg-muted px-3 py-2 text-xs text-foreground">
                {snippet}
              </code>
              <Button variant="outline" size="sm" onClick={() => void copy()} className="shrink-0">
                {copied ? <Check className="mr-1 h-4 w-4" /> : <Copy className="mr-1 h-4 w-4" />}
                {copied ? t("copied") : t("copy")}
              </Button>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">{t("step1Hint")}</p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">{t("widgetTitle")}</span>
              <Input value={title} onChange={(e) => setTitle(e.target.value)} disabled={readOnly} maxLength={60} />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-muted-foreground">{t("color")}</span>
              <div className="flex gap-2">
                <input
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  disabled={readOnly}
                  className="h-9 w-12 cursor-pointer rounded-md border border-border bg-transparent"
                />
                <Input value={color} onChange={(e) => setColor(e.target.value)} disabled={readOnly} maxLength={7} />
              </div>
            </label>
            <label className="space-y-1 text-sm sm:col-span-2">
              <span className="text-muted-foreground">{t("greeting")}</span>
              <Input value={greeting} onChange={(e) => setGreeting(e.target.value)} disabled={readOnly} maxLength={300} />
            </label>
            <label className="space-y-1 text-sm sm:col-span-2">
              <span className="text-muted-foreground">{t("domains")}</span>
              <Input
                value={domains}
                onChange={(e) => setDomains(e.target.value)}
                disabled={readOnly}
                placeholder="tokoanda.com, www.tokoanda.com"
              />
              <span className="block text-xs text-muted-foreground">{t("domainsHint")}</span>
            </label>
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {(["ask_name", "ask_phone", "ask_email"] as const).map((k) => (
              <label key={k} className="flex items-center gap-2 text-sm text-foreground">
                <Switch
                  checked={cfg[k] === true}
                  disabled={readOnly}
                  onCheckedChange={(v) => void onPatch(channel.id, { config: { [k]: v } })}
                />
                {t(k)}
              </label>
            ))}
            <label className="flex items-center gap-2 text-sm text-foreground">
              <Switch
                checked={cfg.dm !== false}
                disabled={readOnly}
                onCheckedChange={(v) => void onPatch(channel.id, { config: { dm: v } })}
              />
              {t("active")}
            </label>
          </div>

          {!readOnly && (
            <div className="flex justify-end">
              <Button size="sm" onClick={() => void save()} disabled={saving}>
                {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                {t("save")}
              </Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}
