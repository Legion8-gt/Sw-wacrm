'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { EyeOff, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import {
  AGENT_VISIBILITY_OPTIONS,
  isAgentVisibility,
  type AgentVisibility,
} from '@/lib/auth/agent-visibility';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { cn } from '@/lib/utils';

/**
 * Settings → Members: what an agent can see. One account-wide choice;
 * owners, admins and viewers always see everything. Enforced by the
 * database (migration 077), so this is the only switch.
 */
export function AgentAccessSettings() {
  const { accountId, canEditSettings, profileLoading } = useAuth();
  const t = useTranslations('Settings.agentAccess');
  const [saved, setSaved] = useState<AgentVisibility | null>(null);
  const [draft, setDraft] = useState<AgentVisibility>('own');
  const [manualRouting, setManualRouting] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    createClient()
      .from('accounts')
      .select('agent_visibility, routing_strategy')
      .eq('id', accountId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error || !data) {
          toast.error(t('loadFailed'));
          return;
        }
        const value = isAgentVisibility(data.agent_visibility)
          ? data.agent_visibility
          : 'own';
        setSaved(value);
        setDraft(value);
        setManualRouting(data.routing_strategy === 'manual');
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, t]);

  const disabled = !canEditSettings || profileLoading || saved === null;
  const dirty = saved !== null && draft !== saved;

  async function handleSave() {
    if (!accountId || !dirty) return;
    setSaving(true);
    const { error } = await createClient()
      .from('accounts')
      .update({ agent_visibility: draft })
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
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground flex items-center gap-2">
          <EyeOff className="text-primary size-4" />
          {t('title')}
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          {t('description')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div
          role="radiogroup"
          aria-label={t('title')}
          className="grid gap-2 sm:grid-cols-3"
        >
          {AGENT_VISIBILITY_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={draft === option}
              disabled={disabled}
              onClick={() => setDraft(option)}
              className={cn(
                'rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                draft === option
                  ? 'border-primary bg-primary/5'
                  : 'border-border hover:bg-muted/50'
              )}
            >
              <div className="text-foreground text-sm font-medium">
                {t(`options.${option}.name`)}
              </div>
              <div className="text-muted-foreground mt-1 text-xs">
                {t(`options.${option}.desc`)}
              </div>
            </button>
          ))}
        </div>

        <p className="text-muted-foreground text-xs">{t('alwaysAll')}</p>

        {draft === 'own' && manualRouting && (
          <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            {t('manualRoutingWarning')}
          </p>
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
