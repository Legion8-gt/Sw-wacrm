'use client';

import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useFormatDuration } from '@/components/dashboard/use-format-duration';
import { formatCurrency } from '@/lib/currency';
import { agentReportCsv, type AgentReport } from '@/lib/reports/reports';

const CSV_COLUMNS = [
  'member',
  'assigned',
  'autoRouted',
  'closed',
  'replies',
  'openNow',
  'pickupMinutes',
  'resolutionMinutes',
  'dealsWon',
  'revenue',
] as const;

export function downloadCsv(filename: string, csv: string) {
  // BOM so Excel opens UTF-8 names (e.g. "Désiré") correctly.
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function AgentTable({
  report,
  currency,
  days,
}: {
  report: AgentReport | null;
  currency: string;
  days: number;
}) {
  const t = useTranslations('Reports.agents');
  const formatDuration = useFormatDuration();
  const agents = report?.agents ?? [];
  const dash = '—';

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
        <CardAction>
          <Button
            variant="outline"
            size="sm"
            disabled={agents.length === 0}
            onClick={() =>
              downloadCsv(
                `agent-report-${days}d-${new Date().toISOString().slice(0, 10)}.csv`,
                agentReportCsv(
                  agents,
                  CSV_COLUMNS.map((c) => t(`columns.${c}`))
                )
              )
            }
          >
            <Download className="size-4" />
            {t('export')}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="px-2">
        {!report ? (
          <div className="bg-muted mx-2 h-40 animate-pulse rounded-lg" />
        ) : agents.length === 0 ? (
          <p className="text-muted-foreground px-2 py-6 text-center text-sm">
            {t('empty')}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.member')}</TableHead>
                <TableHead className="text-right">
                  {t('columns.assigned')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.closed')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.replies')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.openNow')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.pickup')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.resolution')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.dealsWon')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.revenue')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {agents.map((a) => (
                <TableRow key={a.userId}>
                  <TableCell className="font-medium">
                    {a.name || dash}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.assigned}
                    {a.autoRouted > 0 && (
                      <span className="text-muted-foreground ml-1 text-xs">
                        {t('autoShort', { count: a.autoRouted })}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.closed}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.replies}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.openNow}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.medianPickupMinutes === null
                      ? dash
                      : formatDuration(a.medianPickupMinutes)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.medianResolutionMinutes === null
                      ? dash
                      : formatDuration(a.medianResolutionMinutes)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.dealsWon}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCurrency(a.revenue, currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
