import { describe, expect, it } from 'vitest';
import { API_SCOPES } from '@/lib/api-keys/scopes';
import { scopesForRole } from './role-scopes';

describe('scopesForRole', () => {
  it('gives viewers read scopes only', () => {
    const s = scopesForRole('viewer');
    expect(s.every((x) => x.endsWith(':read'))).toBe(true);
    expect(s).not.toContain('messages:send');
  });

  it('lets agents send messages and edit contacts but not broadcast', () => {
    const s = scopesForRole('agent');
    expect(s).toContain('messages:send');
    expect(s).toContain('contacts:write');
    expect(s).not.toContain('broadcasts:send');
    expect(s).not.toContain('webhooks:manage');
  });

  it('gives admins and owners every scope', () => {
    expect(new Set(scopesForRole('admin'))).toEqual(new Set(API_SCOPES));
    expect(new Set(scopesForRole('owner'))).toEqual(new Set(API_SCOPES));
  });

  it('returns a fresh array each call', () => {
    const a = scopesForRole('agent');
    a.push('webhooks:manage');
    expect(scopesForRole('agent')).not.toContain('webhooks:manage');
  });
});
