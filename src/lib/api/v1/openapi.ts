// ============================================================
// OpenAPI 3.1 description of the public API, served at
// GET /api/v1/openapi.json (no auth). Import it into Postman,
// Insomnia, Swagger UI, n8n, Make, or generate a client from it.
//
// openapi.test.ts checks that every route handler under
// src/app/api/v1 is described here (and nothing else is), and that
// every API scope and webhook event is listed — so the spec can't
// silently drift from the code.
// ============================================================

import {
  API_SCOPES,
  SCOPE_DESCRIPTIONS,
  type ApiScope,
} from '@/lib/api-keys/scopes';
import {
  WEBHOOK_EVENTS,
  WEBHOOK_EVENT_DESCRIPTIONS,
} from '@/lib/webhooks/events';
import { DEAL_STATUSES } from '@/lib/api/v1/deals';

type Json = Record<string, unknown>;

const ref = (name: string): Json => ({ $ref: `#/components/schemas/${name}` });
const nullable = (type: string, extra: Json = {}): Json => ({
  type: [type, 'null'],
  ...extra,
});
const uuid: Json = { type: 'string', format: 'uuid' };
const dateTime: Json = { type: 'string', format: 'date-time' };

const dataOf = (schema: Json): Json => ({
  type: 'object',
  required: ['data'],
  properties: { data: schema },
});
const listOf = (schema: Json): Json => ({
  type: 'object',
  required: ['data', 'meta'],
  properties: {
    data: { type: 'array', items: schema },
    meta: { type: 'object', properties: { next_cursor: nullable('string') } },
  },
});
const okResponse = (schema: Json, description = 'OK'): Json => ({
  description,
  content: { 'application/json': { schema } },
});
const errors: Json = {
  400: { $ref: '#/components/responses/BadRequest' },
  401: { $ref: '#/components/responses/Unauthorized' },
  403: { $ref: '#/components/responses/Forbidden' },
  404: { $ref: '#/components/responses/NotFound' },
  429: { $ref: '#/components/responses/RateLimited' },
};
const body = (schema: Json): Json => ({
  required: true,
  content: { 'application/json': { schema } },
});
const pathId = (name = 'id'): Json => ({
  name,
  in: 'path',
  required: true,
  schema: uuid,
});
const query = (name: string, schema: Json, description?: string): Json => ({
  name,
  in: 'query',
  required: false,
  schema,
  ...(description ? { description } : {}),
});
const paging: Json[] = [
  query('limit', { type: 'integer', minimum: 1, maximum: 100, default: 50 }),
  query(
    'cursor',
    { type: 'string' },
    'Opaque `meta.next_cursor` from the previous page'
  ),
];
const days = query(
  'days',
  { type: 'integer', enum: [7, 30, 90], default: 30 },
  'Report window, in days up to now'
);

function op(
  tag: string,
  summary: string,
  scope: ApiScope | null,
  responses: Json,
  extra: Json = {}
): Json {
  return {
    tags: [tag],
    summary,
    description: scope ? `Scope: \`${scope}\`.` : 'Needs only a valid key.',
    ...(scope ? { 'x-required-scope': scope } : {}),
    responses: { ...responses, ...errors },
    ...extra,
  };
}

const deviceOp = (
  summary: string,
  responses: Json,
  extra: Json = {}
): Json => ({
  tags: ['Mobile'],
  summary,
  description:
    "Mobile app only: authenticate with a signed-in user's Supabase access token, not an API key. See docs/mobile-app.md.",
  responses: { ...responses, ...errors },
  ...extra,
});

const schemas: Json = {
  Error: {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: {
            type: 'string',
            description: 'Stable machine code: branch on this',
          },
          message: {
            type: 'string',
            description: 'Human text; may be reworded',
          },
        },
      },
    },
  },
  Tag: {
    type: 'object',
    properties: {
      id: uuid,
      name: { type: 'string' },
      color: { type: 'string' },
      created_at: dateTime,
    },
  },
  Contact: {
    type: 'object',
    properties: {
      id: uuid,
      phone: { type: 'string', example: '+6281234567890' },
      name: nullable('string'),
      email: nullable('string'),
      company: nullable('string'),
      avatar_url: nullable('string'),
      tags: { type: 'array', items: ref('Tag') },
      referral_source: nullable('object', {
        description: 'First-touch Click-to-WhatsApp ad / post referral',
      }),
      referral_received_at: nullable('string', { format: 'date-time' }),
      created_at: dateTime,
      updated_at: nullable('string', { format: 'date-time' }),
    },
  },
  ContactInput: {
    type: 'object',
    properties: {
      phone: {
        type: 'string',
        description: 'E.164 with leading + (required on create)',
      },
      name: nullable('string'),
      email: nullable('string'),
      company: nullable('string'),
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Tag names; created if missing',
      },
    },
  },
  Conversation: {
    type: 'object',
    description: 'A conversation with its embedded contact.',
    properties: {
      id: uuid,
      status: { type: 'string', enum: ['open', 'pending', 'closed'] },
      channel: { type: 'string' },
      assigned_agent_id: nullable('string', { format: 'uuid' }),
      contact: ref('Contact'),
      last_message_at: nullable('string', { format: 'date-time' }),
      created_at: dateTime,
    },
    additionalProperties: true,
  },
  Message: {
    type: 'object',
    properties: {
      id: uuid,
      direction: { type: 'string', enum: ['inbound', 'outbound'] },
      status: nullable('string'),
      whatsapp_message_id: nullable('string'),
      content_type: { type: 'string' },
      content_text: nullable('string'),
      media_url: nullable('string'),
      created_at: dateTime,
    },
    additionalProperties: true,
  },
  SendMessageInput: {
    type: 'object',
    required: ['to'],
    properties: {
      to: { type: 'string', example: '+6281234567890' },
      name: {
        type: 'string',
        description: 'Names the contact only when this call creates it',
      },
      type: {
        type: 'string',
        enum: ['text', 'template', 'image', 'video', 'document', 'audio'],
        default: 'text',
      },
      text: { type: 'string', description: 'Body, or caption for media' },
      media_url: { type: 'string' },
      filename: { type: 'string' },
      template: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          language: { type: 'string', example: 'id' },
          params: {
            description: 'Positional body variables or a structured object',
          },
        },
      },
      reply_to_message_id: uuid,
    },
  },
  SendMessageResult: {
    type: 'object',
    properties: {
      message_id: uuid,
      whatsapp_message_id: { type: 'string' },
      conversation_id: uuid,
      contact_id: uuid,
      contact_created: { type: 'boolean' },
    },
  },
  BroadcastInput: {
    type: 'object',
    required: ['name', 'template_name', 'recipients'],
    properties: {
      name: { type: 'string' },
      template_name: { type: 'string' },
      template_language: { type: 'string', default: 'en_US' },
      recipients: {
        type: 'array',
        maxItems: 1000,
        items: {
          type: 'object',
          required: ['to'],
          properties: {
            to: { type: 'string' },
            params: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
  },
  Broadcast: {
    type: 'object',
    properties: {
      id: uuid,
      name: { type: 'string' },
      status: {
        type: 'string',
        enum: ['draft', 'scheduled', 'sending', 'sent', 'failed'],
      },
      total_recipients: { type: 'integer' },
      sent_count: { type: 'integer' },
      delivered_count: { type: 'integer' },
      read_count: { type: 'integer' },
      failed_count: { type: 'integer' },
    },
    additionalProperties: true,
  },
  Pipeline: {
    type: 'object',
    properties: {
      id: uuid,
      name: { type: 'string' },
      created_at: dateTime,
      stages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: uuid,
            name: { type: 'string' },
            position: { type: 'integer' },
            color: { type: 'string' },
          },
        },
      },
    },
  },
  Deal: {
    type: 'object',
    properties: {
      id: uuid,
      pipeline_id: uuid,
      stage_id: uuid,
      contact_id: nullable('string', { format: 'uuid' }),
      conversation_id: nullable('string', { format: 'uuid' }),
      title: { type: 'string' },
      value: { type: 'number' },
      currency: nullable('string'),
      notes: nullable('string'),
      expected_close_date: nullable('string', { format: 'date' }),
      status: { type: 'string', enum: [...DEAL_STATUSES] },
      assigned_to: nullable('string', { format: 'uuid' }),
      created_at: dateTime,
      updated_at: nullable('string', { format: 'date-time' }),
    },
  },
  DealPatch: {
    type: 'object',
    properties: {
      stage_id: { ...uuid, description: "Must belong to the deal's pipeline" },
      status: { type: 'string', enum: [...DEAL_STATUSES] },
      title: { type: 'string', maxLength: 200 },
      value: { type: 'number', minimum: 0 },
      currency: { type: 'string', example: 'IDR' },
      notes: nullable('string'),
      expected_close_date: nullable('string', { format: 'date' }),
    },
  },
  DealCreate: {
    allOf: [
      ref('DealPatch'),
      {
        type: 'object',
        required: ['pipeline_id', 'contact_id', 'title'],
        properties: {
          pipeline_id: uuid,
          contact_id: uuid,
          conversation_id: uuid,
        },
      },
    ],
    description:
      'stage_id defaults to the first stage; currency defaults to the account currency.',
  },
  Webhook: {
    type: 'object',
    properties: {
      id: uuid,
      url: { type: 'string', format: 'uri' },
      events: {
        type: 'array',
        items: { type: 'string', enum: [...WEBHOOK_EVENTS] },
      },
      is_active: { type: 'boolean' },
      failure_count: { type: 'integer' },
      last_delivery_at: nullable('string', { format: 'date-time' }),
      created_at: dateTime,
      secret: {
        type: 'string',
        description: 'Only in the create response, exactly once',
      },
    },
  },
  WebhookInput: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        format: 'uri',
        description: 'https:// and publicly reachable',
      },
      events: {
        type: 'array',
        minItems: 1,
        items: { type: 'string', enum: [...WEBHOOK_EVENTS] },
      },
      is_active: {
        type: 'boolean',
        description: 'PATCH only; re-enabling clears the failure counter',
      },
    },
  },
  WebhookDelivery: {
    type: 'object',
    description:
      'Body POSTed to your endpoint. Verify `X-Wacrm-Signature: t=<unix>,v1=<hex>` where v1 = HMAC-SHA256(secret, `${t}.${rawBody}`). Dedupe on `id`.',
    properties: {
      id: uuid,
      event: { type: 'string', enum: [...WEBHOOK_EVENTS] },
      occurred_at: dateTime,
      account_id: uuid,
      data: { type: 'object', additionalProperties: true },
    },
  },
  AgentReport: {
    type: 'object',
    properties: {
      days: { type: 'integer' },
      from: dateTime,
      to: dateTime,
      agents: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
      },
      ai: { type: 'object', additionalProperties: true },
    },
  },
  AttributionReport: {
    type: 'object',
    properties: {
      days: { type: 'integer' },
      from: dateTime,
      to: dateTime,
      channels: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
      },
      links: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
      },
      campaigns: {
        type: 'array',
        items: { type: 'object', additionalProperties: true },
      },
    },
  },
  Device: { type: 'object', additionalProperties: true },
};

const paths: Json = {
  '/me': {
    get: op('Account', 'The account and scopes of the calling key', null, {
      200: okResponse(dataOf({ type: 'object' })),
    }),
  },

  '/messages': {
    post: op(
      'Messages',
      'Send a WhatsApp message to a phone number',
      'messages:send',
      { 201: okResponse(dataOf(ref('SendMessageResult')), 'Sent') },
      { requestBody: body(ref('SendMessageInput')) }
    ),
  },

  '/contacts': {
    get: op(
      'Contacts',
      'List contacts, newest first',
      'contacts:read',
      { 200: okResponse(listOf(ref('Contact'))) },
      {
        parameters: [
          ...paging,
          query('search', { type: 'string' }, 'Name or phone'),
          query('tag', uuid, 'Tag id'),
        ],
      }
    ),
    post: op(
      'Contacts',
      'Create a contact (find-or-create by phone)',
      'contacts:write',
      {
        200: okResponse(dataOf(ref('Contact')), 'Existing contact'),
        201: okResponse(dataOf(ref('Contact')), 'Created'),
      },
      { requestBody: body(ref('ContactInput')) }
    ),
  },
  '/contacts/{id}': {
    get: op(
      'Contacts',
      'Read one contact',
      'contacts:read',
      { 200: okResponse(dataOf(ref('Contact'))) },
      { parameters: [pathId()] }
    ),
    patch: op(
      'Contacts',
      'Update a contact (tags replaces its tags)',
      'contacts:write',
      { 200: okResponse(dataOf(ref('Contact'))) },
      { parameters: [pathId()], requestBody: body(ref('ContactInput')) }
    ),
  },
  '/tags': {
    get: op('Contacts', 'List contact tags', 'contacts:read', {
      200: okResponse(dataOf({ type: 'array', items: ref('Tag') })),
    }),
  },

  '/conversations': {
    get: op(
      'Conversations',
      'List conversations, newest first',
      'conversations:read',
      { 200: okResponse(listOf(ref('Conversation'))) },
      {
        parameters: [
          ...paging,
          query('status', {
            type: 'string',
            enum: ['open', 'pending', 'closed'],
          }),
          query('contact_id', uuid),
        ],
      }
    ),
  },
  '/conversations/{id}': {
    get: op(
      'Conversations',
      'Read one conversation',
      'conversations:read',
      { 200: okResponse(dataOf(ref('Conversation'))) },
      { parameters: [pathId()] }
    ),
  },
  '/conversations/{id}/messages': {
    get: op(
      'Messages',
      "List a conversation's messages, newest first",
      'messages:read',
      { 200: okResponse(listOf(ref('Message'))) },
      { parameters: [pathId(), ...paging] }
    ),
  },

  '/broadcasts': {
    post: op(
      'Broadcasts',
      'Launch a template broadcast (sends in the background)',
      'broadcasts:send',
      { 202: okResponse(dataOf({ type: 'object' }), 'Accepted') },
      { requestBody: body(ref('BroadcastInput')) }
    ),
  },
  '/broadcasts/{id}': {
    get: op(
      'Broadcasts',
      'Broadcast status and counts',
      'broadcasts:send',
      { 200: okResponse(dataOf(ref('Broadcast'))) },
      { parameters: [pathId()] }
    ),
  },

  '/pipelines': {
    get: op(
      'Pipelines',
      'List pipelines with ordered stages',
      'pipelines:read',
      { 200: okResponse(dataOf({ type: 'array', items: ref('Pipeline') })) }
    ),
  },
  '/deals': {
    get: op(
      'Pipelines',
      'List deals, newest first',
      'pipelines:read',
      { 200: okResponse(listOf(ref('Deal'))) },
      {
        parameters: [
          ...paging,
          query('pipeline_id', uuid),
          query('stage_id', uuid),
          query('contact_id', uuid),
          query('status', { type: 'string', enum: [...DEAL_STATUSES] }),
        ],
      }
    ),
    post: op(
      'Pipelines',
      'Create a deal',
      'pipelines:write',
      { 201: okResponse(dataOf(ref('Deal')), 'Created') },
      { requestBody: body(ref('DealCreate')) }
    ),
  },
  '/deals/{id}': {
    get: op(
      'Pipelines',
      'Read one deal',
      'pipelines:read',
      { 200: okResponse(dataOf(ref('Deal'))) },
      { parameters: [pathId()] }
    ),
    patch: op(
      'Pipelines',
      'Update a deal: move stage, mark won/lost, edit value',
      'pipelines:write',
      { 200: okResponse(dataOf(ref('Deal'))) },
      { parameters: [pathId()], requestBody: body(ref('DealPatch')) }
    ),
  },

  '/reports/agents': {
    get: op(
      'Reports',
      'Per-agent performance and AI assistant totals',
      'reports:read',
      { 200: okResponse(dataOf(ref('AgentReport'))) },
      { parameters: [days] }
    ),
  },
  '/reports/attribution': {
    get: op(
      'Reports',
      'Lead sources: channels, tracking links, campaigns',
      'reports:read',
      { 200: okResponse(dataOf(ref('AttributionReport'))) },
      { parameters: [days] }
    ),
  },

  '/webhooks': {
    get: op('Webhooks', 'List webhook endpoints', 'webhooks:manage', {
      200: okResponse(listOf(ref('Webhook'))),
    }),
    post: op(
      'Webhooks',
      'Register an endpoint (returns the signing secret once)',
      'webhooks:manage',
      { 201: okResponse(dataOf(ref('Webhook')), 'Created') },
      { requestBody: body(ref('WebhookInput')) }
    ),
  },
  '/webhooks/{id}': {
    get: op(
      'Webhooks',
      'Read one endpoint',
      'webhooks:manage',
      { 200: okResponse(dataOf(ref('Webhook'))) },
      { parameters: [pathId()] }
    ),
    patch: op(
      'Webhooks',
      'Update url, events or is_active',
      'webhooks:manage',
      { 200: okResponse(dataOf(ref('Webhook'))) },
      { parameters: [pathId()], requestBody: body(ref('WebhookInput')) }
    ),
    delete: op(
      'Webhooks',
      'Delete an endpoint',
      'webhooks:manage',
      { 200: okResponse(dataOf({ type: 'object' })) },
      { parameters: [pathId()] }
    ),
  },

  '/devices': {
    get: deviceOp("The signed-in user's registered devices", {
      200: okResponse(listOf(ref('Device'))),
    }),
    post: deviceOp(
      'Register or refresh a push token',
      { 201: okResponse(dataOf(ref('Device')), 'Registered') },
      { requestBody: body({ type: 'object', additionalProperties: true }) }
    ),
    delete: deviceOp('Forget a push token', {
      200: okResponse(dataOf({ type: 'object' })),
    }),
  },
};

/** `get /deals/{id}` → `getDealsById`: stable ids for client generators. */
export function operationId(method: string, apiPath: string): string {
  const words = apiPath
    .split('/')
    .filter(Boolean)
    .map((part) => {
      const param = part.match(/^\{(\w+)\}$/);
      const word = param ? `by_${param[1]}` : part.replace(/\.json$/, '');
      return word
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .map((w) => w[0].toUpperCase() + w.slice(1))
        .join('');
    });
  return method.toLowerCase() + words.join('');
}

function withOperationIds(input: Json): Json {
  return Object.fromEntries(
    Object.entries(input).map(([apiPath, ops]) => [
      apiPath,
      Object.fromEntries(
        Object.entries(ops as Record<string, Json>).map(([method, o]) => [
          method,
          { operationId: operationId(method, apiPath), ...o },
        ])
      ),
    ])
  );
}

export function buildOpenApiSpec(serverUrl: string): Json {
  const scopeList = API_SCOPES.map(
    (s) => `- \`${s}\`: ${SCOPE_DESCRIPTIONS[s]}`
  ).join('\n');
  const eventList = WEBHOOK_EVENTS.map(
    (e) => `- \`${e}\`: ${WEBHOOK_EVENT_DESCRIPTIONS[e]}`
  ).join('\n');
  return {
    openapi: '3.1.0',
    info: {
      title: 'WhatsApp CRM public API',
      version: '1.1.0',
      description: [
        'Send messages, manage contacts and deals, read reports, and receive events by webhook.',
        'Authenticate with `Authorization: Bearer wacrm_live_…` (Settings → API keys).',
        'Every response is `{ "data": … }` or `{ "error": { "code", "message" } }`.',
        '',
        '**Scopes**',
        scopeList,
        '',
        '**Webhook events**',
        eventList,
      ].join('\n'),
    },
    servers: [{ url: serverUrl }],
    security: [{ apiKey: [] }],
    tags: [
      'Account',
      'Messages',
      'Contacts',
      'Conversations',
      'Broadcasts',
      'Pipelines',
      'Reports',
      'Webhooks',
      'Mobile',
    ].map((name) => ({ name })),
    paths: withOperationIds(paths),
    webhooks: Object.fromEntries(
      WEBHOOK_EVENTS.map((e) => [
        e,
        {
          post: {
            summary: WEBHOOK_EVENT_DESCRIPTIONS[e],
            requestBody: body(ref('WebhookDelivery')),
            responses: {
              200: { description: 'Any 2xx acknowledges the delivery' },
            },
          },
        },
      ])
    ),
    components: {
      securitySchemes: {
        apiKey: {
          type: 'http',
          scheme: 'bearer',
          description:
            'API key `wacrm_live_…`, or a signed-in user token for the mobile app',
        },
      },
      schemas,
      responses: {
        BadRequest: okResponse(ref('Error'), 'Invalid input'),
        Unauthorized: okResponse(
          ref('Error'),
          'Missing, unknown, revoked or expired key'
        ),
        Forbidden: okResponse(ref('Error'), 'The key lacks the required scope'),
        NotFound: okResponse(ref('Error'), 'Not found in this account'),
        RateLimited: okResponse(
          ref('Error'),
          'Per-key rate limit exceeded (see Retry-After)'
        ),
      },
    },
  };
}
