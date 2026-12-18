// ============================================================
// Public API (v1) — pipelines, stages and deals.
//
// Pure input parsing + serialization live here so they are unit
// tested without a database (deals.test.ts). Routes scope every query
// by the API key's account.
// ============================================================

import { isUuid } from '@/lib/api/v1/pagination';

export const DEAL_STATUSES = ['open', 'won', 'lost'] as const;
export type DealStatus = (typeof DEAL_STATUSES)[number];

export const DEAL_SELECT =
  'id, pipeline_id, stage_id, contact_id, conversation_id, title, value, currency, notes, expected_close_date, status, assigned_to, created_at, updated_at';

export interface DealRow {
  id: string;
  pipeline_id: string;
  stage_id: string;
  contact_id: string | null;
  conversation_id: string | null;
  title: string;
  value: number | string | null;
  currency: string | null;
  notes: string | null;
  expected_close_date: string | null;
  status: string | null;
  assigned_to: string | null;
  created_at: string;
  updated_at: string | null;
}

export function serializeDeal(row: DealRow) {
  return {
    id: row.id,
    pipeline_id: row.pipeline_id,
    stage_id: row.stage_id,
    contact_id: row.contact_id,
    conversation_id: row.conversation_id,
    title: row.title,
    value: row.value === null ? 0 : Number(row.value),
    currency: row.currency,
    notes: row.notes,
    expected_close_date: row.expected_close_date,
    status: row.status ?? 'open',
    assigned_to: row.assigned_to,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface StageRow {
  id: string;
  name: string;
  position: number;
  color: string;
}

export interface PipelineRow {
  id: string;
  name: string;
  created_at: string;
  pipeline_stages?: StageRow[] | null;
}

export function serializePipeline(row: PipelineRow) {
  return {
    id: row.id,
    name: row.name,
    created_at: row.created_at,
    stages: [...(row.pipeline_stages ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((s) => ({
        id: s.id,
        name: s.name,
        position: s.position,
        color: s.color,
      })),
  };
}

export class DealInputError extends Error {}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

function optString(
  body: Record<string, unknown>,
  key: string,
  max: number
): string | null | undefined {
  if (!(key in body)) return undefined;
  const v = body[key];
  if (v === null) return null;
  if (typeof v !== 'string')
    throw new DealInputError(`'${key}' must be a string`);
  const t = v.trim();
  if (t.length > max)
    throw new DealInputError(`'${key}' is longer than ${max} characters`);
  return t;
}

function optUuid(
  body: Record<string, unknown>,
  key: string
): string | null | undefined {
  if (!(key in body)) return undefined;
  const v = body[key];
  if (v === null) return null;
  if (typeof v !== 'string' || !isUuid(v))
    throw new DealInputError(`'${key}' must be a UUID`);
  return v;
}

export interface DealPatch {
  stage_id?: string;
  status?: DealStatus;
  title?: string;
  value?: number;
  currency?: string;
  notes?: string | null;
  expected_close_date?: string | null;
}

export interface DealCreate extends DealPatch {
  pipeline_id: string;
  contact_id: string;
  title: string;
  conversation_id?: string | null;
}

/** Validate the editable fields shared by create and update. */
export function parseDealPatch(input: unknown): DealPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new DealInputError('Body must be a JSON object');
  }
  const body = input as Record<string, unknown>;
  const out: DealPatch = {};

  const stage = optUuid(body, 'stage_id');
  if (stage === null) throw new DealInputError("'stage_id' cannot be null");
  if (stage !== undefined) out.stage_id = stage;

  if ('status' in body) {
    if (!(DEAL_STATUSES as readonly unknown[]).includes(body.status)) {
      throw new DealInputError(
        `'status' must be one of: ${DEAL_STATUSES.join(', ')}`
      );
    }
    out.status = body.status as DealStatus;
  }

  const title = optString(body, 'title', 200);
  if (title === null || title === '')
    throw new DealInputError("'title' cannot be empty");
  if (title !== undefined) out.title = title;

  if ('value' in body) {
    const n = typeof body.value === 'string' ? Number(body.value) : body.value;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n >= 1e10) {
      throw new DealInputError("'value' must be a non-negative number");
    }
    out.value = Math.round(n * 100) / 100;
  }

  const currency = optString(body, 'currency', 3);
  if (currency !== undefined) {
    if (currency === null || !CURRENCY_RE.test(currency.toUpperCase())) {
      throw new DealInputError("'currency' must be a 3-letter code, e.g. IDR");
    }
    out.currency = currency.toUpperCase();
  }

  const notes = optString(body, 'notes', 5000);
  if (notes !== undefined) out.notes = notes === '' ? null : notes;

  const close = optString(body, 'expected_close_date', 10);
  if (close !== undefined) {
    if (close !== null && close !== '' && !DATE_RE.test(close)) {
      throw new DealInputError("'expected_close_date' must be YYYY-MM-DD");
    }
    out.expected_close_date = close === '' ? null : close;
  }

  return out;
}

/** Validate a create body: required ids + title, then the shared fields. */
export function parseDealCreate(input: unknown): DealCreate {
  const patch = parseDealPatch(input);
  const body = input as Record<string, unknown>;
  const pipeline = optUuid(body, 'pipeline_id');
  const contact = optUuid(body, 'contact_id');
  if (!pipeline) throw new DealInputError("'pipeline_id' is required");
  if (!contact) throw new DealInputError("'contact_id' is required");
  if (!patch.title) throw new DealInputError("'title' is required");
  const conversation = optUuid(body, 'conversation_id');
  return {
    ...patch,
    title: patch.title,
    pipeline_id: pipeline,
    contact_id: contact,
    ...(conversation !== undefined ? { conversation_id: conversation } : {}),
  };
}
