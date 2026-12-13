'use client';

import type { LucideIcon } from 'lucide-react';
import { Bot, CheckCheck, Sparkles, UserPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Sparkline } from '@/components/dashboard/sparkline';
import { Card, CardContent } from '@/components/ui/card';
import { trendChange, type AgentReport, type TrendPoint } from '@/lib/reports/reports';
import { cn } from '@/lib/utils';

function Stat({
  label,
  value,
  hint,
  icon: Icon,
  series,
  change,
}: {
  label: string;
  value: string | number;
  hint?: string;
  icon: LucideIcon;
  series?: number[];
  change?: number | null;
}) {
  const t = useTranslations('Reports.summary');
  return (
    <Card size="sm">
      <CardContent className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-muted-foreground text-xs">{label}</p>
          <span className="bg-primary-soft text-primary flex size-7 items-center justify-center rounded-lg">
            <Icon className="size-4" aria-hidden />
          </span>
        </div>
        <div className="flex items-baseline gap-2">
          <p className="text-foreground text-2xl font-semibold tabular-nums">{value}</p>
          {typeof change === 'number' && change !== 0 && (
            <span
              className={cn(
                'rounded-full px-1.5 py-0.5 text-[11px] font-medium tabular-nums',
                change > 0 ? 'bg-status-good/10 text-status-good' : 'bg-status-critical/10 text-status-critical',
              )}
              title={t('changeHint')}
            >
              {change > 0 ? '▲' : '▼'} {Math.abs(change)}%
            </span>
          )}
        </div>
        {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
        {series && <Sparkline values={series} />}
      </CardContent>
    </Card>
  );
}

export function AiSummary({
  report,
  leads,
  trend,
}: {
  report: AgentReport | null;
  leads: number | null;
  trend?: TrendPoint[] | null;
}) {
  const t = useTranslations('Reports.summary');
  const ai = report?.ai;
  const pct = (part: number, whole: number) =>
    whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—';
  const closed = report
    ? report.agents.reduce((s, a) => s + a.closed, 0)
    : null;
  const series = (key: 'leads' | 'aiReplies' | 'handoffs' | 'closed') =>
    trend && trend.length > 1 ? trend.map((p) => p[key]) : undefined;
  const change = (key: 'leads' | 'aiReplies' | 'handoffs' | 'closed') =>
    trend ? trendChange(trend, key) : null;

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <Stat
        icon={UserPlus}
        label={t('leads')}
        value={leads ?? '—'}
        series={series('leads')}
        change={change('leads')}
      />
      <Stat
        icon={Bot}
        label={t('aiConversations')}
        value={ai?.conversations ?? '—'}
        hint={ai ? t('aiReplies', { count: ai.replies }) : undefined}
        series={series('aiReplies')}
        change={change('aiReplies')}
      />
      <Stat
        icon={Sparkles}
        label={t('aiResolved')}
        value={ai ? pct(ai.resolvedWithoutHuman, ai.conversations) : '—'}
        hint={ai ? t('handoffs', { count: ai.handoffs }) : undefined}
        series={series('handoffs')}
      />
      <Stat
        icon={CheckCheck}
        label={t('closed')}
        value={closed ?? '—'}
        series={series('closed')}
        change={change('closed')}
      />
    </div>
  );
}
