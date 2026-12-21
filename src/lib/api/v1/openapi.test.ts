import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

import { buildOpenApiSpec, operationId } from './openapi';
import { API_SCOPES } from '@/lib/api-keys/scopes';
import { WEBHOOK_EVENTS } from '@/lib/webhooks/events';

const V1_DIR = path.join(process.cwd(), 'src/app/api/v1');
const METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const;

/** Every (path, method) exported by a route handler under /api/v1. */
function routeOperations(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (name === 'route.ts') {
        const rel = path.relative(V1_DIR, dir).split(path.sep).join('/');
        if (rel === 'openapi.json') continue;
        const apiPath = '/' + rel.replace(/\[(\w+)\]/g, '{$1}');
        const src = readFileSync(full, 'utf8');
        for (const m of METHODS) {
          if (new RegExp(`export (async )?function ${m}\\b`).test(src)) {
            out.push(`${m.toLowerCase()} ${apiPath}`);
          }
        }
      }
    }
  };
  walk(V1_DIR);
  return out.sort();
}

describe('OpenAPI spec', () => {
  const spec = buildOpenApiSpec('https://crm.example.com/api/v1') as {
    openapi: string;
    servers: { url: string }[];
    paths: Record<string, Record<string, { 'x-required-scope'?: string }>>;
    webhooks: Record<string, unknown>;
    info: { description: string };
  };

  it('is OpenAPI 3.1 and uses the given server', () => {
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.servers[0].url).toBe('https://crm.example.com/api/v1');
  });

  it('describes exactly the route handlers that exist', () => {
    const documented = Object.entries(spec.paths)
      .flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m} ${p}`))
      .sort();
    expect(documented).toEqual(routeOperations());
  });

  it('only references known scopes, and lists every scope', () => {
    for (const ops of Object.values(spec.paths)) {
      for (const op of Object.values(ops)) {
        const scope = op['x-required-scope'];
        if (scope) expect(API_SCOPES).toContain(scope);
      }
    }
    for (const scope of API_SCOPES)
      expect(spec.info.description).toContain(`\`${scope}\``);
  });

  it('gives every operation a unique operationId', () => {
    expect(operationId('get', '/deals/{id}')).toBe('getDealsById');
    expect(operationId('get', '/conversations/{id}/messages')).toBe(
      'getConversationsByIdMessages'
    );
    const ids = Object.values(spec.paths).flatMap((ops) =>
      Object.values(ops).map((o) => (o as { operationId?: string }).operationId)
    );
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('documents every webhook event', () => {
    expect(Object.keys(spec.webhooks).sort()).toEqual(
      [...WEBHOOK_EVENTS].sort()
    );
  });

  it('resolves every $ref', () => {
    const json = JSON.stringify(spec);
    const full = spec as unknown as {
      components: Record<string, Record<string, unknown>>;
    };
    for (const [, kind, name] of json.matchAll(
      /"#\/components\/(\w+)\/(\w+)"/g
    )) {
      expect(full.components[kind]?.[name], `${kind}/${name}`).toBeDefined();
    }
  });
});
