'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Shuffle } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { fetchAccountMembers, memberLabel } from '@/lib/account/members';
import {
  isRoutingStrategy,
  ROUTING_STRATEGIES,
  type RoutingStrategy,
} from '@/lib/routing/auto-route';
import type { AccountMember } from '@/types';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface RoutingState {
  strategy: RoutingStrategy;
  onlineOnly: boolean;
  maxOpen: string;
  excluded: string[];
}

function sameState(a: RoutingState | null, b: RoutingState) {
  if (!a) return false;
  return (
    a.strategy === b.strategy &&
    a.onlineOnly === b.onlineOnly &&
    a.maxOpen === b.maxOpen &&
    [...a.excluded].sort().join() === [...b.excluded].sort().join()
  );
}

function parseMaxOpen(value: string): number | null | undefined {
  if (value.trim() === '') return null; // no cap
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : undefined;
}

/**
 * One card, three decisions: how chats are shared out, whether only
 * online teammates get them, and who is in the rotation. Replaces a
 * per-flow "assign agent" step: routing applies everywhere a chat
 * needs a human (AI handoff, AI cap reached, AI off).
 */
export function RoutingSettings() {
  const { accountId, canEditSettings, profileLoading } = useAuth();
  const t = useTranslations('Settings.routing');
  const [saved, setSaved] = useState<RoutingState | null>(null);
  const [draft, setDraft] = useState<RoutingState>({
    strategy: 'manual',
    onlineOnly: true,
    maxOpen: '',
    excluded: [],
  });
  const [members, setMembers] = useState<AccountMember[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    createClient()
      .from('accounts')
      .select(
        'routing_strategy, routing_online_only, routing_max_open, routing_excluded_ids'
      )
      .eq('id', accountId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error || !data) {
          toast.error(t('loadFailed'));
          return;
        }
        const state: RoutingState = {
          strategy: isRoutingStrategy(data.routing_strategy)
            ? data.routing_strategy
            : 'manual',
          onlineOnly: data.routing_online_only ?? true,
          maxOpen:
            data.routing_max_open == null ? '' : String(data.routing_max_open),
          excluded: data.routing_excluded_ids ?? [],
        };
        setSaved(state);
        setDraft(state);
      });
    fetchAccountMembers().then((list) => {
      if (!cancelled) setMembers(list.filter((m) => m.role !== 'viewer'));
    });
    return () => {
      cancelled = true;
    };
  }, [accountId, t]);

  const maxOpen = parseMaxOpen(draft.maxOpen);
  const valid = maxOpen !== undefined;
  const dirty = valid && !sameState(saved, draft);
  const disabled = !canEditSettings || profileLoading || saved === null;
  const routingOn = draft.strategy !== 'manual';
  const inRotation = useMemo(
    () => members.filter((m) => !draft.excluded.includes(m.user_id)).length,
    [members, draft.excluded]
  );

  function toggleMember(userId: string, included: boolean) {
    setDraft((d) => ({
      ...d,
      excluded: included
        ? d.excluded.filter((id) => id !== userId)
        : [...d.excluded, userId],
    }));
  }

  async function handleSave() {
    if (!accountId || !dirty || maxOpen === undefined) return;
    setSaving(true);
    const { error } = await createClient()
      .from('accounts')
      .update({
        routing_strategy: draft.strategy,
        routing_online_only: draft.onlineOnly,
        routing_max_open: maxOpen,
        routing_excluded_ids: draft.excluded,
      })
      .eq('id', accountId);
    setSaving(false);
    if (error) {
      toast.error(t('saveFailed'));
      return;
    }
    setSaved(draft);
    toast.success(t('saveSuccess'));
  }

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle className="text-foreground flex items-center gap-2">
          <Shuffle className="text-primary size-4" />
          {t('title')}
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          {t('description')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div
          role="radiogroup"
          aria-label={t('strategyLabel')}
          className="grid gap-2 sm:grid-cols-3"
        >
          {ROUTING_STRATEGIES.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={draft.strategy === s}
              disabled={disabled}
              onClick={() => setDraft((d) => ({ ...d, strategy: s }))}
              className={cn(
                'rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                draft.strategy === s
                  ? 'border-primary bg-primary/5'
                  : 'border-border hover:bg-muted/50'
              )}
            >
              <div className="text-foreground text-sm font-medium">
                {t(`strategies.${s}.name`)}
              </div>
              <div className="text-muted-foreground mt-1 text-xs">
                {t(`strategies.${s}.desc`)}
              </div>
            </button>
          ))}
        </div>

        {routingOn && (
          <>
            <div className="flex items-start justify-between gap-4">
              <div>
                <Label className="text-foreground">{t('onlineOnly')}</Label>
                <p className="text-muted-foreground text-xs">
                  {t('onlineOnlyDesc')}
                </p>
              </div>
              <Switch
                checked={draft.onlineOnly}
                onCheckedChange={(v) =>
                  setDraft((d) => ({ ...d, onlineOnly: v }))
                }
                disabled={disabled}
              />
            </div>

            <div className="grid gap-2 sm:max-w-xs">
              <Label htmlFor="routing-max-open" className="text-foreground">
                {t('maxOpen')}
              </Label>
              <Input
                id="routing-max-open"
                type="number"
                inputMode="numeric"
                min={1}
                max={1000}
                placeholder={t('maxOpenPlaceholder')}
                value={draft.maxOpen}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, maxOpen: e.target.value }))
                }
                disabled={disabled}
                aria-invalid={!valid}
              />
              <p className="text-muted-foreground text-xs">
                {valid ? t('maxOpenHint') : t('maxOpenInvalid')}
              </p>
            </div>

            <div className="space-y-2">
              <Label className="text-foreground">
                {t('members', { count: inRotation })}
              </Label>
              <p className="text-muted-foreground text-xs">
                {t('membersDesc')}
              </p>
              <ul className="divide-y rounded-lg border">
                {members.map((m) => {
                  const included = !draft.excluded.includes(m.user_id);
                  return (
                    <li
                      key={m.user_id}
                      className="flex items-center gap-3 px-3 py-2"
                    >
                      <Checkbox
                        id={`route-${m.user_id}`}
                        checked={included}
                        onCheckedChange={(v) =>
                          toggleMember(m.user_id, v === true)
                        }
                        disabled={disabled}
                      />
                      <label
                        htmlFor={`route-${m.user_id}`}
                        className="text-foreground text-sm"
                      >
                        {memberLabel(m)}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        )}

        {canEditSettings ? (
          <Button onClick={handleSave} disabled={saving || !dirty}>
            {saving ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                {t('saving')}
              </>
            ) : (
              t('save')
            )}
          </Button>
        ) : (
          <p className="text-muted-foreground text-xs">{t('adminOnly')}</p>
        )}
      </CardContent>
    </Card>
  );
}
