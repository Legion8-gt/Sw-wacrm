'use client';

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  buildInsights,
  loadReports,
  parseReportRange,
  REPORT_RANGES,
  type AgentReport,
  type AttributionReport,
  type ReportRange,
  type TrendPoint,
} from '@/lib/reports/reports';
import { AgentTable } from '@/components/reports/agent-table';
import { AiSummary } from '@/components/reports/ai-summary';
import { InsightsCard } from '@/components/reports/insights-card';
import { SourcesCard } from '@/components/reports/sources-card';
import { TrackingLinksCard } from '@/components/reports/tracking-links-card';
import { TrendCard } from '@/components/reports/trend-card';
import { TeamLoadCard } from '@/components/reports/team-load-card';

export default function ReportsPage() {
  return (
    <Suspense fallback={null}>
      <ReportsPageInner />
    </Suspense>
  );
}

function ReportsPageInner() {
  const t = useTranslations('Reports');
  const router = useRouter();
  const searchParams = useSearchParams();
  const range = parseReportRange(searchParams.get('range'));
  const { accountId, canEditSettings, defaultCurrency } = useAuth();

  const [data, setData] = useState<{
    days: ReportRange;
    agents: AgentReport;
    attribution: AttributionReport;
    trend: TrendPoint[];
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const requestRef = useRef(0);

  const refresh = useCallback((days: ReportRange) => {
    const request = ++requestRef.current;
    loadReports(createClient(), days)
      .then((result) => {
        if (request !== requestRef.current) return;
        setData({ days, ...result });
        setFailed(false);
      })
      .catch((err) => {
        if (request !== requestRef.current) return;
        console.error('[reports] load failed:', err);
        setFailed(true);
      });
  }, []);

  useEffect(() => {
    refresh(range);
  }, [range, refresh]);

  const current = data?.days === range ? data : null;
  const insights = useMemo(
    () => (current ? buildInsights(current.agents, current.attribution) : null),
    [current]
  );
  const leads = current
    ? current.attribution.channels.reduce((s, c) => s + c.leads, 0)
    : null;

  function changeRange(next: ReportRange) {
    const params = new URLSearchParams(searchParams.toString());
    params.set('range', String(next));
    router.replace(`/reports?${params.toString()}`, { scroll: false });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-foreground text-xl font-semibold">
            {t('title')}
          </h1>
          <p className="text-muted-foreground text-sm">{t('description')}</p>
        </div>
        <Tabs
          value={String(range)}
          onValueChange={(v) => changeRange(parseReportRange(String(v)))}
        >
          <TabsList aria-label={t('rangeLabel')}>
            {REPORT_RANGES.map((r) => (
              <TabsTrigger key={r} value={String(r)} className="px-2.5 text-xs">
                {t(`range.${r}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      {failed && !current ? (
        <div className="border-border flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed py-16 text-center">
          <p className="text-muted-foreground text-sm">{t('loadFailed')}</p>
          <Button variant="outline" size="sm" onClick={() => refresh(range)}>
            {t('retry')}
          </Button>
        </div>
      ) : (
        <>
          <AiSummary
            report={current?.agents ?? null}
            leads={leads}
            trend={current?.trend ?? null}
          />
          <InsightsCard insights={insights} />
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <TrendCard trend={current?.trend ?? null} />
            <TeamLoadCard report={current?.agents ?? null} />
          </div>
          <AgentTable
            report={current?.agents ?? null}
            currency={defaultCurrency}
            days={range}
          />
          <div className="grid grid-cols-1 gap-4 2xl:grid-cols-2">
            <div id="sources" className="scroll-mt-20">
              <SourcesCard
                report={current?.attribution ?? null}
                currency={defaultCurrency}
              />
            </div>
            <div id="tracking-links" className="scroll-mt-20">
              <TrackingLinksCard
                links={current?.attribution.links ?? null}
                accountId={accountId}
                canEdit={canEditSettings}
                onChanged={() => refresh(range)}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
