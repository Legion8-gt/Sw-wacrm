'use client';

import { AlertTriangle, Lightbulb, TrendingUp } from 'lucide-react';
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
  good: { icon: TrendingUp, className: 'text-status-good' },
  warn: { icon: AlertTriangle, className: 'text-status-warning' },
  info: { icon: Lightbulb, className: 'text-primary' },
} as const;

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
          <ul className="space-y-3">
            {insights.map((insight, i) => {
              const { icon: Icon, className } = TONE[insight.tone];
              const values = { ...insight.values };
              if (typeof values.channel === 'string') {
                values.channel = tc.has(values.channel)
                  ? tc(values.channel)
                  : values.channel;
              }
              return (
                <li
                  key={`${insight.id}-${i}`}
                  className="flex items-start gap-3"
                >
                  <Icon className={cn('mt-0.5 size-4 shrink-0', className)} />
                  <div className="space-y-0.5">
                    <p className="text-foreground text-sm">
                      {t(`${insight.id}.text`, values)}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {t(`${insight.id}.action`, values)}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
