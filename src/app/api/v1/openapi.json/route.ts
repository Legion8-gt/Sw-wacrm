// ============================================================
// GET /api/v1/openapi.json — machine-readable API description.
// Public (no key): it documents the API, it exposes no data.
// ============================================================

import { NextResponse } from 'next/server';

import { buildOpenApiSpec } from '@/lib/api/v1/openapi';

export function GET(request: Request) {
  const url = new URL(request.url);
  const proto =
    request.headers.get('x-forwarded-proto') ?? url.protocol.replace(':', '');
  const host =
    request.headers.get('x-forwarded-host') ??
    request.headers.get('host') ??
    url.host;
  return NextResponse.json(buildOpenApiSpec(`${proto}://${host}/api/v1`), {
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
