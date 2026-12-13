'use client';

import Link from 'next/link';
import { AlertTriangle, ArrowRight, Lightbulb, TrendingUp } from 'lucide-react';
import { useTranslations } from 'next-intl';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import type { Insight } from '@/lib/reports/reports';
import { cn } from '@/lib/utils';

const TONE = {
  good: {
    icon: TrendingUp,
    className: 'text-status-good',
    box: 'border-status-good/30 bg-status-good/5',
  },
  warn: {
    icon: AlertTriangle,
    className: 'text-status-warning',
    box: 'border-status-warning/40 bg-status-warning/5',
  },
  info: {
    icon: Lightbulb,
    className: 'text-primary',
    box: 'border-primary/30 bg-primary-soft',
  },
} as const;

/** Where each finding's follow-up happens. */
const ACTION_HREF: Partial<Record<Insight['id'], string>> = {
  clicksNoLeads: '#tracking-links',
  slowPickup: '/settings?tab=inbox',
  overloaded: '/settings?tab=inbox',
  highHandoff: '/agents',
  aiDeflection: '/agents',
  topChannel: '#sources',
  bestConverting: '#sources',
};

export function InsightsCard({ insights }: { insights: Insight[] | null }) {
  const t = useTranslations('Reports.insights');
  const tc = useTranslations('Reports.channels');

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {!insights ? (
          <div className="bg-muted h-16 animate-pulse rounded-lg" />
        ) : (
          insights.length === 0 ? null : (
          <ul className="grid gap-3 md:grid-cols-2">
            {insights.map((insight, i) => {
              const { icon: Icon, className, box } = TONE[insight.tone];
              const values = { ...insight.values };
              if (typeof values.channel === 'string') {
                values.channel = tc.has(values.channel)
                  ? tc(values.channel)
                  : values.channel;
              }
              const href = ACTION_HREF[insight.id];
              return (
                <li
                  key={`${insight.id}-${i}`}
                  className={cn('flex items-start gap-3 rounded-xl border p-3.5', box)}
                >
                  <span className="bg-card flex size-8 shrink-0 items-center justify-center rounded-lg shadow-xs">
                    <Icon className={cn('size-4', className)} />
                  </span>
                  <div className="min-w-0 space-y-1">
                    <p className="text-foreground text-sm font-medium">
                      {t(`${insight.id}.text`, values)}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {t(`${insight.id}.action`, values)}
                    </p>
                    {href && (
                      <Link
                        href={href}
                        className="text-primary inline-flex items-center gap-1 pt-0.5 text-xs font-medium hover:underline"
                      >
                        {t('open')} <ArrowRight className="size-3" />
                      </Link>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          )
        )}
      </CardContent>
    </Card>
  );
}
