// Website live-chat widget: config sanitising, CORS and visitor ids.

export interface WidgetConfig {
  title: string
  greeting: string
  color: string
  position: 'right' | 'left'
  /** Ask for name (and optionally WhatsApp number / email) before the first message. */
  ask_name: boolean
  ask_phone: boolean
  ask_email: boolean
  /** Website origins allowed to load the chat; empty = any site. */
  allowed_origins: string[]
  dm: boolean
}

export const DEFAULT_WIDGET_CONFIG: WidgetConfig = {
  title: 'Chat dengan kami',
  greeting: 'Halo! Ada yang bisa kami bantu?',
  color: '#f97316',
  position: 'right',
  ask_name: true,
  ask_phone: false,
  ask_email: false,
  allowed_origins: [],
  dm: true,
}

const HEX = /^#[0-9a-fA-F]{6}$/

function text(v: unknown, fallback: string, max: number): string {
  return typeof v === 'string' && v.trim() ? Array.from(v.trim()).slice(0, max).join('') : fallback
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback
}

export function normalizeOrigin(raw: string): string | null {
  try {
    const u = new URL(raw.includes('://') ? raw : `https://${raw}`)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return u.origin
  } catch {
    return null
  }
}

export function sanitizeWidgetConfig(input: Record<string, unknown>): WidgetConfig {
  const d = DEFAULT_WIDGET_CONFIG
  const origins = Array.isArray(input.allowed_origins)
    ? (input.allowed_origins as unknown[])
        .filter((o): o is string => typeof o === 'string')
        .map(normalizeOrigin)
        .filter((o): o is string => !!o)
        .slice(0, 20)
    : d.allowed_origins
  return {
    title: text(input.title, d.title, 60),
    greeting: text(input.greeting, d.greeting, 300),
    color: typeof input.color === 'string' && HEX.test(input.color) ? input.color : d.color,
    position: input.position === 'left' ? 'left' : 'right',
    ask_name: bool(input.ask_name, d.ask_name),
    ask_phone: bool(input.ask_phone, d.ask_phone),
    ask_email: bool(input.ask_email, d.ask_email),
    allowed_origins: [...new Set(origins)],
    dm: bool(input.dm, d.dm),
  }
}

/** What the browser widget may see (no allow-list, nothing internal). */
export function publicWidgetConfig(c: WidgetConfig) {
  return {
    title: c.title,
    greeting: c.greeting,
    color: c.color,
    position: c.position,
    ask_name: c.ask_name,
    ask_phone: c.ask_phone,
    ask_email: c.ask_email,
  }
}

/** Visitor ids are random, client-generated, and act as the chat's bearer secret. */
export const VISITOR_ID = /^v_[A-Za-z0-9_-]{24,64}$/

export function isOriginAllowed(config: WidgetConfig, origin: string | null): boolean {
  if (config.allowed_origins.length === 0) return true
  if (!origin) return false
  return config.allowed_origins.includes(origin)
}

export function corsHeaders(origin: string | null): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin ?? '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
}

export function widgetSnippet(origin: string, key: string): string {
  return `<script src="${origin}/chat-widget.js" data-key="${key}" async></script>`
}
