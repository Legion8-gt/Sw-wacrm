'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Archive, Copy, Loader2, Plus } from 'lucide-react';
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
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { createClient } from '@/lib/supabase/client';
import {
  generateRefCode,
  normalizeWaPhone,
  slugify,
  TRACKING_CHANNELS,
  type TrackingChannel,
} from '@/lib/attribution/tracking';
import type { LinkRow } from '@/lib/reports/reports';

const PHONE_STORAGE_KEY = 'wacrm.trackingLinkPhone';

function publicLinkUrl(slug: string): string {
  const base =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() || window.location.origin;
  return `${base.replace(/\/+$/, '')}/l/${slug}`;
}

export function TrackingLinksCard({
  links,
  accountId,
  canEdit,
  onChanged,
}: {
  links: LinkRow[] | null;
  accountId: string | null;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations('Reports.links');
  const tc = useTranslations('Reports.channels');
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<TrackingChannel>('instagram');
  const [campaign, setCampaign] = useState('');
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');

  function openDialog() {
    setName('');
    setCampaign('');
    setMessage(t('defaultMessage'));
    setChannel('instagram');
    setPhone(window.localStorage.getItem(PHONE_STORAGE_KEY) ?? '');
    setOpen(true);
  }

  const normalizedPhone = normalizeWaPhone(phone);
  const slugBase = (slugify(`${channel}-${name}`) || slugify(channel))
    .slice(0, 40)
    .replace(/-+$/, '');
  const canSave = name.trim().length > 0 && normalizedPhone !== null;

  async function handleCreate() {
    if (!accountId || !normalizedPhone || !canSave) return;
    setSaving(true);
    const db = createClient();
    // A short random suffix keeps slugs unique without a round trip.
    let error: { code?: string; message: string } | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const slug = `${slugBase}-${generateRefCode().toLowerCase().slice(0, 4)}`;
      const res = await db.from('tracking_links').insert({
        account_id: accountId,
        slug,
        ref_code: generateRefCode(),
        name: name.trim(),
        channel,
        campaign: campaign.trim() || null,
        wa_phone: normalizedPhone,
        prefill_message: message.trim() || null,
      });
      error = res.error;
      if (!error || error.code !== '23505') break; // retry only on a unique clash
    }
    setSaving(false);
    if (error) {
      toast.error(t('createFailed'));
      return;
    }
    window.localStorage.setItem(PHONE_STORAGE_KEY, phone);
    toast.success(t('created'));
    setOpen(false);
    onChanged();
  }

  async function handleArchive(id: string) {
    const { error } = await createClient()
      .from('tracking_links')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', id);
    if (error) {
      toast.error(t('archiveFailed'));
      return;
    }
    onChanged();
  }

  async function copy(slug: string) {
    try {
      await navigator.clipboard.writeText(publicLinkUrl(slug));
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
        {canEdit && (
          <CardAction>
            <Button size="sm" onClick={openDialog}>
              <Plus className="size-4" />
              {t('new')}
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="px-2">
        {!links ? (
          <div className="bg-muted mx-2 h-24 animate-pulse rounded-lg" />
        ) : links.length === 0 ? (
          <p className="text-muted-foreground px-2 py-6 text-center text-sm">
            {t('empty')}
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('columns.name')}</TableHead>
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
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {links.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>
                    <div className="font-medium">{l.name}</div>
                    <div className="text-muted-foreground text-xs">
                      /l/{l.slug}
                      {l.campaign ? ` · ${l.campaign}` : ''}
                    </div>
                  </TableCell>
                  <TableCell>
                    {tc.has(l.channel) ? tc(l.channel) : l.channel}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {l.clicks}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {l.leads}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {l.dealsWon}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('copy')}
                        onClick={() => copy(l.slug)}
                      >
                        <Copy className="size-4" />
                      </Button>
                      {canEdit && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('archive')}
                          onClick={() => handleArchive(l.id)}
                        >
                          <Archive className="size-4" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="bg-popover border-border sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('dialogTitle')}</DialogTitle>
            <DialogDescription>{t('dialogDescription')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-2">
              <Label htmlFor="tl-name">{t('fields.name')}</Label>
              <Input
                id="tl-name"
                value={name}
                maxLength={120}
                placeholder={t('fields.namePlaceholder')}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tl-channel">{t('fields.channel')}</Label>
              <Select
                value={channel}
                onValueChange={(v) => v && setChannel(v as TrackingChannel)}
              >
                <SelectTrigger id="tl-channel">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TRACKING_CHANNELS.map((c) => (
                    <SelectItem key={c} value={c}>
                      {tc(c)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tl-campaign">{t('fields.campaign')}</Label>
              <Input
                id="tl-campaign"
                value={campaign}
                maxLength={120}
                placeholder={t('fields.campaignPlaceholder')}
                onChange={(e) => setCampaign(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tl-phone">{t('fields.phone')}</Label>
              <Input
                id="tl-phone"
                inputMode="tel"
                value={phone}
                placeholder="0812xxxxxxx"
                aria-invalid={phone !== '' && normalizedPhone === null}
                onChange={(e) => setPhone(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                {t('fields.phoneHint')}
              </p>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="tl-message">{t('fields.message')}</Label>
              <Textarea
                id="tl-message"
                value={message}
                maxLength={500}
                rows={3}
                onChange={(e) => setMessage(e.target.value)}
              />
              <p className="text-muted-foreground text-xs">
                {t('fields.messageHint')}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('cancel')}
            </Button>
            <Button onClick={handleCreate} disabled={!canSave || saving}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              {t('create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
