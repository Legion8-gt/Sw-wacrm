import { describe, expect, it } from 'vitest';
import { isRoutingStrategy, needsHumanRouting } from './auto-route';

const open = {
  assignedAgentId: null,
  status: 'open',
  aiAutoreplyDisabled: false,
  aiReplyCount: 0,
};
const aiOn = {
  autoReplyOn: true,
  maxRepliesPerConversation: 5,
  hasAutoResponders: false,
};
const aiOff = {
  autoReplyOn: false,
  maxRepliesPerConversation: 0,
  hasAutoResponders: false,
};

describe('needsHumanRouting', () => {
  it('leaves the thread to the AI while it is still answering', () => {
    expect(needsHumanRouting(open, aiOn)).toBe(false);
  });

  it('routes once the AI hands off or hits its cap', () => {
    expect(
      needsHumanRouting({ ...open, aiAutoreplyDisabled: true }, aiOn)
    ).toBe(true);
    expect(needsHumanRouting({ ...open, aiReplyCount: 5 }, aiOn)).toBe(true);
  });

  it('routes straight away when AI is off or stands down for automations', () => {
    expect(needsHumanRouting(open, aiOff)).toBe(true);
    expect(needsHumanRouting(open, { ...aiOn, hasAutoResponders: true })).toBe(
      true
    );
  });

  it('never touches owned or closed threads', () => {
    expect(needsHumanRouting({ ...open, assignedAgentId: 'u1' }, aiOff)).toBe(
      false
    );
    expect(needsHumanRouting({ ...open, status: 'closed' }, aiOff)).toBe(false);
  });
});

describe('isRoutingStrategy', () => {
  it('accepts only known strategies', () => {
    expect(isRoutingStrategy('round_robin')).toBe(true);
    expect(isRoutingStrategy('least_busy')).toBe(true);
    expect(isRoutingStrategy('random')).toBe(false);
  });
});
