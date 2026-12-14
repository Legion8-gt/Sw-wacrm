"use client";

import {
  Camera,
  Globe,
  MessageCircle,
  MessageSquareText,
  MessagesSquare,
  Music2,
  Play,
  type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { ConversationChannel } from "@/lib/channels/types";

// Small coloured mark that tells an agent at a glance where a chat came
// from. Generic icons on platform colours (no logo artwork).

export const CHANNEL_STYLE: Record<
  ConversationChannel,
  { icon: LucideIcon; className: string }
> = {
  whatsapp: { icon: MessageCircle, className: "bg-emerald-500 text-white" },
  web: { icon: Globe, className: "bg-orange-500 text-white" },
  instagram: { icon: Camera, className: "bg-pink-500 text-white" },
  instagram_comment: { icon: MessageSquareText, className: "bg-pink-500 text-white" },
  facebook: { icon: MessagesSquare, className: "bg-blue-600 text-white" },
  facebook_comment: { icon: MessageSquareText, className: "bg-blue-600 text-white" },
  youtube_comment: { icon: Play, className: "bg-red-600 text-white" },
  tiktok: { icon: Music2, className: "bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900" },
};

export function ChannelBadge({
  channel = "whatsapp",
  size = "sm",
  className,
}: {
  channel?: ConversationChannel;
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const t = useTranslations("Channels.names");
  const style = CHANNEL_STYLE[channel] ?? CHANNEL_STYLE.whatsapp;
  const Icon = style.icon;
  const box = size === "xs" ? "h-4 w-4" : size === "md" ? "h-7 w-7" : "h-5 w-5";
  const ico = size === "xs" ? "h-2.5 w-2.5" : size === "md" ? "h-4 w-4" : "h-3 w-3";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full ring-2 ring-card",
        box,
        style.className,
        className,
      )}
      title={t(channel)}
      aria-label={t(channel)}
    >
      <Icon className={ico} />
    </span>
  );
}
