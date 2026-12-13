import { describe, expect, it } from 'vitest'
import id from '../../../messages/id.json'
import {
  describeAutomation,
  describeStep,
  describeTrigger,
  shorten,
  stepsTreeFromRows,
  summaryOneLiner,
  type SummaryTranslator,
} from './describe'

// Minimal ICU-ish translator over the real Indonesian catalogue, so the
// test also catches missing keys.
const t: SummaryTranslator = (key, values = {}) => {
  let node: unknown = id.Automations.summary
  for (const part of key.split('.')) node = (node as Record<string, unknown>)?.[part]
  if (typeof node !== 'string') throw new Error(`missing key ${key}`)
  return node.replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? `{${k}}`))
}

describe('describeTrigger', () => {
  it('names keywords and match type', () => {
    expect(
      describeTrigger('keyword_match', { keywords: ['harga', 'promo'], match_type: 'contains' }, t),
    ).toBe('Saat pesan mengandung “harga”, “promo”')
    expect(describeTrigger('keyword_match', { keywords: [], match_type: 'exact' }, t)).toBe(
      'Saat pesan persis (belum diisi)',
    )
  })

  it('resolves tag names through lookups', () => {
    expect(describeTrigger('tag_added', { tag_id: 't1' }, t, { tag: () => 'VIP' })).toBe(
      'Saat tag VIP ditambahkan',
    )
  })

  it('handles simple triggers and unknown ones', () => {
    expect(describeTrigger('first_inbound_message', {}, t)).toBe(
      'Saat kontak mengirim pesan pertamanya',
    )
    expect(describeTrigger('mystery', null, t)).toBe('Saat mystery')
  })
})

describe('describeStep', () => {
  it('quotes and shortens message text', () => {
    const long = 'a'.repeat(100)
    expect(describeStep({ step_type: 'send_message', step_config: { text: long } }, t)).toBe(
      `Kirim pesan “${shorten(long)}”`,
    )
    expect(shorten(long).length).toBe(60)
  })

  it('describes assignment modes', () => {
    expect(
      describeStep({ step_type: 'assign_conversation', step_config: { mode: 'round_robin' } }, t),
    ).toBe('Bagikan ke agen secara bergiliran')
    expect(
      describeStep(
        { step_type: 'assign_conversation', step_config: { mode: 'specific', agent_id: 'u1' } },
        t,
        { agent: () => 'Rina' },
      ),
    ).toBe('Tugaskan ke Rina')
  })

  it('describes waits and flags a missing duration', () => {
    expect(describeStep({ step_type: 'wait', step_config: { amount: 2, unit: 'hours' } }, t)).toBe(
      'Tunggu 2 jam',
    )
    expect(describeStep({ step_type: 'wait', step_config: {} }, t)).toBe(
      'Tunggu (durasi belum diisi)',
    )
  })

  it('adds wait-for-reply to interactive sends', () => {
    expect(
      describeStep(
        { step_type: 'send_buttons', step_config: { body: 'Pilih paket', wait_for_reply: true } },
        t,
      ),
    ).toBe('Kirim pesan bertombol “Pilih paket”, lalu tunggu balasan')
  })

  it('shows only the webhook host', () => {
    expect(
      describeStep(
        { step_type: 'send_webhook', step_config: { url: 'https://hooks.example.com/x?token=1' } },
        t,
      ),
    ).toBe('Kirim data ke hooks.example.com')
  })
})

describe('describeAutomation', () => {
  it('walks condition branches with depth and empty markers', () => {
    const s = describeAutomation(
      {
        trigger_type: 'new_message_received',
        trigger_config: {},
        steps: [
          {
            step_type: 'condition',
            step_config: { subject: 'time_of_day', operand: '18:00-09:00' },
            branches: {
              yes: [{ step_type: 'send_message', step_config: { text: 'Kami sedang tutup' } }],
              no: [],
            },
          },
          { step_type: 'close_conversation', step_config: {} },
        ],
      },
      t,
    )
    expect(s.when).toBe('Saat ada pesan masuk')
    expect(s.stepCount).toBe(3)
    expect(s.lines.map((l) => [l.depth, l.kind, l.text])).toEqual([
      [0, 'condition', 'Cek: apakah sekarang jam 18:00-09:00?'],
      [1, 'branch', 'Jika ya'],
      [2, 'step', 'Kirim pesan “Kami sedang tutup”'],
      [1, 'branch', 'Jika tidak'],
      [2, 'empty', 'tidak melakukan apa-apa'],
      [0, 'step', 'Tutup percakapan'],
    ])
  })
})

describe('summaryOneLiner', () => {
  it('names the first steps and counts the rest', () => {
    const s = describeAutomation(
      {
        trigger_type: 'first_inbound_message',
        trigger_config: {},
        steps: [
          { step_type: 'send_message', step_config: { text: 'Halo!' } },
          { step_type: 'add_tag', step_config: { tag_id: 'x' } },
          { step_type: 'close_conversation', step_config: {} },
        ],
      },
      t,
      { tag: () => 'Baru' },
    )
    expect(summaryOneLiner(s, t)).toBe(
      'Saat kontak mengirim pesan pertamanya, lalu kirim pesan “Halo!”, lalu beri tag Baru (+1 langkah lagi)',
    )
  })

  it('says when there are no steps', () => {
    const s = describeAutomation({ trigger_type: 'new_contact_created', trigger_config: {}, steps: [] }, t)
    expect(summaryOneLiner(s, t)).toBe('Saat kontak baru dibuat, belum ada langkah')
  })
})

describe('stepsTreeFromRows', () => {
  it('nests children under their condition by branch and position', () => {
    const tree = stepsTreeFromRows([
      { id: 'b', step_type: 'close_conversation', step_config: {}, position: 1 },
      { id: 'a', step_type: 'condition', step_config: { subject: 'tag_presence' }, position: 0 },
      { id: 'n1', parent_step_id: 'a', branch: 'no', step_type: 'wait', step_config: {}, position: 0 },
      { id: 'y2', parent_step_id: 'a', branch: 'yes', step_type: 'add_tag', step_config: {}, position: 1 },
      { id: 'y1', parent_step_id: 'a', branch: 'yes', step_type: 'send_message', step_config: null, position: 0 },
    ])
    expect(tree.map((s) => s.step_type)).toEqual(['condition', 'close_conversation'])
    expect(tree[0].branches?.yes?.map((s) => s.step_type)).toEqual(['send_message', 'add_tag'])
    expect(tree[0].branches?.no?.map((s) => s.step_type)).toEqual(['wait'])
    expect(tree[0].branches?.yes?.[0].step_config).toEqual({})
  })
})
