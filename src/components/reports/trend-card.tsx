'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';

import { BarChart } from '@/components/tremor/bar-chart';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { APP_FORMAT_LOCALE } from '@/lib/i18n/format-locale';
import type { TrendPoint } from '@/lib/reports/reports';

/**
 * Day-by-day bars: new leads, chats the AI handed to a person, and
 * chats the team closed. Long windows are bucketed by week so the bars
 * stay readable.
 */
export function TrendCard({ trend }: { trend: TrendPoint[] | null }) {
  const t = useTranslations('Reports.trend');
  const labels = {
    leads: t('leads'),
    handoffs: t('handoffs'),
    closed: t('closed'),
  };

  const data = useMemo(() => {
    if (!trend) return [];
    const weekly = trend.length > 45;
    const fmt = new Intl.DateTimeFormat(APP_FORMAT_LOCALE, {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
    const buckets: { label: string; leads: number; handoffs: number; closed: number }[] = [];
    trend.forEach((p, i) => {
      if (!weekly || i % 7 === 0) {
        buckets.push({
          label: fmt.format(new Date(`${p.day}T00:00:00Z`)),
          leads: 0,
          handoffs: 0,
          closed: 0,
        });
      }
      const b = buckets[buckets.length - 1];
      b.leads += p.leads;
      b.handoffs += p.handoffs;
      b.closed += p.closed;
    });
    return buckets.map((b) => ({
      day: b.label,
      [labels.leads]: b.leads,
      [labels.handoffs]: b.handoffs,
      [labels.closed]: b.closed,
    }));
    // labels change only with the locale
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trend]);

  const empty = !!trend && trend.every((p) => p.leads + p.handoffs + p.closed === 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {!trend ? (
          <div className="bg-muted h-[240px] animate-pulse rounded-lg" />
        ) : empty ? (
          <div className="border-border text-muted-foreground flex h-[240px] items-center justify-center rounded-lg border border-dashed px-6 text-center text-sm">
            {t('empty')}
          </div>
        ) : (
          <BarChart
            data={data}
            index="day"
            categories={[labels.leads, labels.handoffs, labels.closed]}
            colors={['amber', 'cyan', 'emerald']}
            valueFormatter={(v) => String(v)}
            allowDecimals={false}
            yAxisWidth={32}
            legendPosition="left"
            className="h-[240px]"
          />
        )}
      </CardContent>
    </Card>
  );
}
