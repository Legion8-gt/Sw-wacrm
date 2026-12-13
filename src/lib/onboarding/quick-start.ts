// ============================================================
// Quick start — the short list that gets a team from sign-up to
// "AI answers, then hands off to the right person" in a few clicks.
// Pure step logic here; the card loads the facts.
// ============================================================

export interface QuickStartFacts {
  whatsappConnected: boolean;
  aiAutoReply: boolean;
  routingOn: boolean;
  memberCount: number;
  hasApprovedTemplate: boolean;
  hasTrackingLink: boolean;
}

export type QuickStartStepId =
  | 'whatsapp'
  | 'ai'
  | 'routing'
  | 'teammate'
  | 'template'
  | 'trackingLink';

export interface QuickStartStep {
  id: QuickStartStepId;
  done: boolean;
  href: string;
  /** Steps that only an admin can complete. */
  adminOnly: boolean;
}

/** In the order a new team should do them. */
export function quickStartSteps(f: QuickStartFacts): QuickStartStep[] {
  return [
    { id: 'whatsapp', done: f.whatsappConnected, href: '/settings?tab=whatsapp', adminOnly: true },
    { id: 'ai', done: f.aiAutoReply, href: '/agents', adminOnly: true },
    { id: 'teammate', done: f.memberCount > 1, href: '/settings?tab=members', adminOnly: true },
    { id: 'routing', done: f.routingOn, href: '/settings?tab=inbox', adminOnly: true },
    { id: 'template', done: f.hasApprovedTemplate, href: '/settings?tab=templates', adminOnly: true },
    { id: 'trackingLink', done: f.hasTrackingLink, href: '/reports#tracking-links', adminOnly: true },
  ];
}

export function dismissKey(accountId: string): string {
  return `wacrm.quickstart.dismissed.${accountId}`;
}
