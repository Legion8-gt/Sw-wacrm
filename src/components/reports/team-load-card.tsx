'use client';

import { useTranslations } from 'next-intl';

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import type { AgentReport } from '@/lib/reports/reports';

/**
 * Who closed the most chats in the period, and how many each person
 * has open right now — a quick read on workload balance.
 */
export function TeamLoadCard({ report }: { report: AgentReport | null }) {
  const t = useTranslations('Reports.team');
  const rows = report
    ? [...report.agents]
        .filter((a) => a.closed > 0 || a.openNow > 0 || a.assigned > 0)
        .sort((a, b) => b.closed - a.closed || b.openNow - a.openNow)
        .slice(0, 8)
    : null;
  const max = rows ? Math.max(1, ...rows.map((r) => Math.max(r.closed, r.openNow))) : 1;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        {!rows ? (
          <div className="bg-muted h-[240px] animate-pulse rounded-lg" />
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground py-10 text-center text-sm">{t('empty')}</p>
        ) : (
          <ul className="space-y-4">
            {rows.map((a) => (
              <li key={a.userId} className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="text-foreground truncate font-medium">{a.name ?? '—'}</span>
                  <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                    {t('closedCount', { count: a.closed })} · {t('openCount', { count: a.openNow })}
                  </span>
                </div>
                <div className="bg-muted relative h-2 overflow-hidden rounded-full" aria-hidden>
                  <div
                    className="bg-primary absolute inset-y-0 left-0 rounded-full"
                    style={{ width: `${(a.closed / max) * 100}%` }}
                  />
                </div>
                <div className="bg-muted/60 relative h-1 overflow-hidden rounded-full" aria-hidden>
                  <div
                    className="bg-status-warning absolute inset-y-0 left-0 rounded-full"
                    style={{ width: `${(a.openNow / max) * 100}%` }}
                  />
                </div>
              </li>
            ))}
            <li className="text-muted-foreground flex gap-4 pt-1 text-xs">
              <span className="flex items-center gap-1.5">
                <span className="bg-primary size-2 rounded-full" /> {t('legendClosed')}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="bg-status-warning size-2 rounded-full" /> {t('legendOpen')}
              </span>
            </li>
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
