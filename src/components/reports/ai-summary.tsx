'use client';

import { useTranslations } from 'next-intl';

import { Card, CardContent } from '@/components/ui/card';
import type { AgentReport } from '@/lib/reports/reports';

function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string | number;
  hint?: string;
}) {
  return (
    <Card size="sm">
      <CardContent className="space-y-1">
        <p className="text-muted-foreground text-xs">{label}</p>
        <p className="text-foreground text-2xl font-semibold tabular-nums">
          {value}
        </p>
        {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      </CardContent>
    </Card>
  );
}

export function AiSummary({
  report,
  leads,
}: {
  report: AgentReport | null;
  leads: number | null;
}) {
  const t = useTranslations('Reports.summary');
  const ai = report?.ai;
  const pct = (part: number, whole: number) =>
    whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—';
  const closed = report
    ? report.agents.reduce((s, a) => s + a.closed, 0)
    : null;

  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <Stat label={t('leads')} value={leads ?? '—'} />
      <Stat
        label={t('aiConversations')}
        value={ai?.conversations ?? '—'}
        hint={ai ? t('aiReplies', { count: ai.replies }) : undefined}
      />
      <Stat
        label={t('aiResolved')}
        value={ai ? pct(ai.resolvedWithoutHuman, ai.conversations) : '—'}
        hint={ai ? t('handoffs', { count: ai.handoffs }) : undefined}
      />
      <Stat label={t('closed')} value={closed ?? '—'} />
    </div>
  );
}
