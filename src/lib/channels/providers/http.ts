// Small fetch helpers shared by the platform adapters. Errors carry the
// platform's own message so the inbox can show why a send failed.

export class ProviderError extends Error {
  readonly status: number
  readonly provider: string
  constructor(provider: string, status: number, message: string) {
    super(message)
    this.name = 'ProviderError'
    this.status = status
    this.provider = provider
  }
}

export async function fetchJson<T = Record<string, unknown>>(
  provider: string,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    const text = await res.text()
    let body: unknown = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = { raw: text.slice(0, 500) }
    }
    if (!res.ok) {
      throw new ProviderError(provider, res.status, extractMessage(body) ?? `HTTP ${res.status}`)
    }
    return body as T
  } finally {
    clearTimeout(timer)
  }
}

function extractMessage(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  const err = b.error as Record<string, unknown> | string | undefined
  if (typeof err === 'string') return (b.error_description as string) || err
  if (err && typeof err.message === 'string') return err.message
  if (typeof b.message === 'string') return b.message
  return null
}
