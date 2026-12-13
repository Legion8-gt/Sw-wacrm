'use client';

import { useTranslations } from 'next-intl';

import {
  Card,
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
import { formatCurrency } from '@/lib/currency';
import type { AttributionReport } from '@/lib/reports/reports';

export function SourcesCard({
  report,
  currency,
}: {
  report: AttributionReport | null;
  currency: string;
}) {
  const t = useTranslations('Reports.sources');
  const tc = useTranslations('Reports.channels');
  const channels = report?.channels ?? [];
  const total = channels.reduce((s, c) => s + c.leads, 0);
  const label = (c: string) => (tc.has(c) ? tc(c) : c);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6 px-2">
        {!report ? (
          <div className="bg-muted mx-2 h-40 animate-pulse rounded-lg" />
        ) : channels.length === 0 ? (
          <p className="text-muted-foreground px-2 py-6 text-center text-sm">
            {t('empty')}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.channel')}</TableHead>
                <TableHead className="text-right">
                  {t('columns.clicks')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.leads')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.dealsWon')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.conversion')}
                </TableHead>
                <TableHead className="text-right">
                  {t('columns.revenue')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {channels.map((c) => (
                <TableRow key={c.channel}>
                  <TableCell>
                    <div className="font-medium">{label(c.channel)}</div>
                    <div className="bg-muted mt-1 h-1.5 w-full max-w-40 overflow-hidden rounded-full">
                      <div
                        className="bg-primary h-full rounded-full"
                        style={{
                          width: `${total > 0 ? (c.leads / total) * 100 : 0}%`,
                        }}
                      />
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {c.clicks || '—'}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {c.leads}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {c.dealsWon}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {c.leads > 0
                      ? `${Math.round((c.dealsWon / c.leads) * 100)}%`
                      : '—'}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatCurrency(c.revenue, currency)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {report && report.campaigns.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-foreground px-2 text-sm font-medium">
              {t('campaignsTitle')}
            </h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('columns.campaign')}</TableHead>
                  <TableHead>{t('columns.channel')}</TableHead>
                  <TableHead className="text-right">
                    {t('columns.leads')}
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
                {report.campaigns.map((c) => (
                  <TableRow key={`${c.channel}-${c.campaign}`}>
                    <TableCell className="font-medium">{c.campaign}</TableCell>
                    <TableCell>{label(c.channel)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c.leads}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c.dealsWon}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(c.revenue, currency)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
