import { describe, expect, it } from 'vitest';
import { quickStartSteps, type QuickStartFacts } from './quick-start';

const none: QuickStartFacts = {
  whatsappConnected: false,
  aiAutoReply: false,
  routingOn: false,
  memberCount: 1,
  hasApprovedTemplate: false,
  hasTrackingLink: false,
};

describe('quickStartSteps', () => {
  it('lists the steps in setup order, all open for a new account', () => {
    const steps = quickStartSteps(none);
    expect(steps.map((s) => s.id)).toEqual(['whatsapp', 'ai', 'teammate', 'routing', 'template', 'trackingLink']);
    expect(steps.every((s) => !s.done)).toBe(true);
  });

  it('marks each fact as its step', () => {
    const steps = quickStartSteps({
      whatsappConnected: true,
      aiAutoReply: true,
      routingOn: true,
      memberCount: 2,
      hasApprovedTemplate: true,
      hasTrackingLink: true,
    });
    expect(steps.every((s) => s.done)).toBe(true);
  });

  it('needs a second member for the teammate step', () => {
    expect(quickStartSteps({ ...none, memberCount: 1 }).find((s) => s.id === 'teammate')!.done).toBe(false);
    expect(quickStartSteps({ ...none, memberCount: 3 }).find((s) => s.id === 'teammate')!.done).toBe(true);
  });
});
