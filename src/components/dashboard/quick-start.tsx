'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Check, X } from 'lucide-react'
import { useTranslations } from 'next-intl'

import { buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useAuth } from '@/hooks/use-auth'
import type { OverviewSetup } from '@/lib/dashboard/overview'
import { dismissKey, quickStartSteps, type QuickStartFacts } from '@/lib/onboarding/quick-start'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'

/**
 * Six steps from sign-up to "AI answers first, then the right teammate
 * takes over". Shown on the dashboard until every step is done (or the
 * team hides it). One button per step, always pointing at the page
 * where that step is finished — no wizard to get lost in.
 */
export function QuickStart({ setup, compact = false }: { setup: OverviewSetup; compact?: boolean }) {
  const t = useTranslations('Dashboard.quickStart')
  const { accountId, canEditSettings } = useAuth()
  const [extra, setExtra] = useState<Pick<QuickStartFacts, 'aiAutoReply' | 'routingOn' | 'hasTrackingLink'> | null>(null)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    if (!accountId) return
    const db = createClient()
    let cancelled = false
    Promise.all([
      db.from('ai_configs').select('is_active, auto_reply_enabled').eq('account_id', accountId).maybeSingle(),
      db.from('accounts').select('routing_strategy').eq('id', accountId).maybeSingle(),
      db.from('tracking_links').select('id', { count: 'exact', head: true }).eq('account_id', accountId),
    ]).then(([ai, acct, links]) => {
      if (cancelled) return
      // Read the per-account "hidden" flag together with the facts so
      // the card never flashes before we know whether to show it.
      setDismissed(localStorage.getItem(dismissKey(accountId)) === '1')
      setExtra({
        aiAutoReply: !!(ai.data?.is_active && ai.data?.auto_reply_enabled),
        routingOn: !!acct.data?.routing_strategy && acct.data.routing_strategy !== 'manual',
        hasTrackingLink: (links.count ?? 0) > 0,
      })
    })
    return () => {
      cancelled = true
    }
  }, [accountId])

  if (!extra) return null
  const steps = quickStartSteps({
    whatsappConnected: setup.whatsappConnected,
    memberCount: setup.memberCount,
    hasApprovedTemplate: setup.hasApprovedTemplate,
    ...extra,
  })
  const done = steps.filter((s) => s.done).length
  if (done === steps.length) return null
  if (compact && dismissed) return null
  const next = steps.find((s) => !s.done)

  function hide() {
    if (accountId) localStorage.setItem(dismissKey(accountId), '1')
    setDismissed(true)
  }

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3">
        <div className="space-y-1">
          <CardTitle>{t('title')}</CardTitle>
          <CardDescription>{t('description', { done, total: steps.length })}</CardDescription>
        </div>
        {compact && (
          <button
            type="button"
            onClick={hide}
            className="text-muted-foreground hover:text-foreground rounded-md p-1"
            aria-label={t('hide')}
            title={t('hide')}
          >
            <X className="size-4" />
          </button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <div
          className="bg-muted h-1.5 overflow-hidden rounded-full"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={steps.length}
          aria-valuenow={done}
          aria-label={t('description', { done, total: steps.length })}
        >
          <div className="bg-primary h-full rounded-full transition-all" style={{ width: `${(done / steps.length) * 100}%` }} />
        </div>
        <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {steps.map((s, i) => {
            const isNext = s.id === next?.id
            return (
              <li
                key={s.id}
                className={cn(
                  'flex items-start gap-3 rounded-xl border p-3',
                  isNext ? 'border-primary/50 bg-primary-soft' : 'border-border',
                  s.done && 'opacity-70',
                )}
              >
                <span
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                    s.done ? 'bg-status-good text-white' : isNext ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
                  )}
                >
                  {s.done ? <Check className="size-4" aria-hidden /> : i + 1}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className={cn('text-sm font-medium', s.done ? 'text-muted-foreground line-through' : 'text-foreground')}>
                    {t(`steps.${s.id}.title`)}
                    <span className="sr-only"> {s.done ? t('doneLabel') : t('todoLabel')}</span>
                  </p>
                  {!s.done && <p className="text-muted-foreground text-xs">{t(`steps.${s.id}.description`)}</p>}
                  {!s.done &&
                    (s.adminOnly && !canEditSettings ? (
                      <p className="text-muted-foreground text-xs italic">{t('askAdmin')}</p>
                    ) : (
                      <Link
                        href={s.href}
                        className={cn(buttonVariants({ variant: isNext ? 'default' : 'outline', size: 'sm' }), 'mt-1')}
                      >
                        {t(`steps.${s.id}.action`)}
                      </Link>
                    ))}
                </div>
              </li>
            )
          })}
        </ol>
      </CardContent>
    </Card>
  )
}
