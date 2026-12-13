import type { AutomationStepType, AutomationTriggerType } from '@/types'

// ------------------------------------------------------------
// Plain-language summary of an automation ("When … → then …").
//
// Pure and React-free so the list page, the builder and tests can all
// share it. Text comes from the `Automations.summary` catalogue; names
// of tags / agents / custom fields are resolved through optional
// lookups so the summary reads "Tag VIP" instead of a UUID.
// ------------------------------------------------------------

/** Translator for the `Automations.summary` namespace. */
export type SummaryTranslator = (
  key: string,
  values?: Record<string, string | number>,
) => string

export interface SummaryLookups {
  tag?: (id: string) => string | undefined
  agent?: (id: string) => string | undefined
  field?: (key: string) => string | undefined
}

/** Tree shape shared by the builder (`BuilderStep`) and `stepsTreeFromRows`. */
export interface DescribableStep {
  step_type: AutomationStepType | string
  step_config: Record<string, unknown>
  branches?: { yes?: DescribableStep[]; no?: DescribableStep[] }
}

export interface SummaryLine {
  /** Nesting level: 0 for root steps, +1 inside each condition branch. */
  depth: number
  kind: 'step' | 'condition' | 'branch' | 'empty'
  /** Only set for `branch` lines. */
  branch?: 'yes' | 'no'
  text: string
}

export interface AutomationSummary {
  when: string
  lines: SummaryLine[]
  /** Number of real steps (branch headers excluded). */
  stepCount: number
}

const MAX_QUOTE = 60

export function shorten(text: string, max = MAX_QUOTE): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : ''
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.map(str).filter(Boolean) : []
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

export function describeTrigger(
  type: AutomationTriggerType | string,
  config: Record<string, unknown> | null | undefined,
  t: SummaryTranslator,
  lookups: SummaryLookups = {},
): string {
  const cfg = config ?? {}
  const missing = t('missing')
  switch (type) {
    case 'keyword_match': {
      const words = strList(cfg.keywords)
      const keywords = words.length ? words.map((w) => `“${w}”`).join(', ') : missing
      const match = str(cfg.match_type)
      const key =
        match === 'exact' ? 'when.keywordExact' : match === 'word' ? 'when.keywordWord' : 'when.keywordContains'
      return t(key, { keywords })
    }
    case 'interactive_reply': {
      const ids = strList(cfg.reply_ids)
      return t('when.interactive_reply', { ids: ids.length ? ids.join(', ') : missing })
    }
    case 'tag_added': {
      const id = str(cfg.tag_id)
      return t('when.tag_added', { tag: id ? (lookups.tag?.(id) ?? id) : missing })
    }
    case 'time_based': {
      const schedule = str(cfg.schedule)
      return t('when.time_based', { schedule: schedule || missing })
    }
    case 'new_message_received':
    case 'first_inbound_message':
    case 'new_contact_created':
    case 'conversation_assigned':
      return t(`when.${type}`)
    default:
      return t('when.unknown', { type: String(type) })
  }
}

function describeCondition(
  cfg: Record<string, unknown>,
  t: SummaryTranslator,
  lookups: SummaryLookups,
): string {
  const missing = t('missing')
  const operand = str(cfg.operand)
  const value = str(cfg.value)
  switch (cfg.subject) {
    case 'time_of_day':
      return t('condition.time', { range: operand || missing })
    case 'tag_presence':
      return t('condition.tag', { tag: operand ? (lookups.tag?.(operand) ?? operand) : missing })
    case 'contact_field':
      return t('condition.field', {
        field: operand ? (lookups.field?.(operand) ?? operand) : missing,
        value: value ? shorten(value) : missing,
      })
    case 'message_content':
      return t('condition.message', { value: value ? shorten(value) : missing })
    default:
      return t('condition.unknown')
  }
}

export function describeStep(
  step: DescribableStep,
  t: SummaryTranslator,
  lookups: SummaryLookups = {},
): string {
  const cfg = step.step_config ?? {}
  const missing = t('missing')
  const quote = (v: unknown) => {
    const s = str(v)
    return s ? shorten(s) : missing
  }
  switch (step.step_type) {
    case 'send_message':
      return t('steps.send_message', { text: quote(cfg.text) })
    case 'send_buttons':
    case 'send_list': {
      const base = t(`steps.${step.step_type}`, { text: quote(cfg.body) })
      return cfg.wait_for_reply === true ? t('steps.waitForReply', { step: base }) : base
    }
    case 'send_template':
      return t('steps.send_template', { name: str(cfg.template_name) || missing })
    case 'add_tag':
    case 'remove_tag': {
      const id = str(cfg.tag_id)
      return t(`steps.${step.step_type}`, { tag: id ? (lookups.tag?.(id) ?? id) : missing })
    }
    case 'assign_conversation': {
      if (cfg.mode === 'specific') {
        const id = str(cfg.agent_id)
        return t('steps.assignSpecific', { agent: id ? (lookups.agent?.(id) ?? id) : missing })
      }
      return t('steps.assignRoundRobin')
    }
    case 'update_contact_field': {
      const field = str(cfg.field)
      return t('steps.update_contact_field', {
        field: field ? (lookups.field?.(field) ?? field) : missing,
        value: quote(cfg.value),
      })
    }
    case 'create_deal':
      return t('steps.create_deal', { title: quote(cfg.title) })
    case 'wait': {
      const amount = Number(cfg.amount)
      const unit = str(cfg.unit)
      if (!Number.isFinite(amount) || amount <= 0 || !['minutes', 'hours', 'days'].includes(unit)) {
        return t('steps.waitMissing')
      }
      return t(`steps.wait.${unit}`, { amount })
    }
    case 'condition':
      return describeCondition(cfg, t, lookups)
    case 'send_webhook': {
      const url = str(cfg.url)
      return t('steps.send_webhook', { host: url ? hostOf(url) : missing })
    }
    case 'close_conversation':
      return t('steps.close_conversation')
    default:
      return t('steps.unknown', { type: String(step.step_type) })
  }
}

export function describeAutomation(
  input: {
    trigger_type: AutomationTriggerType | string
    trigger_config: Record<string, unknown> | null | undefined
    steps: DescribableStep[]
  },
  t: SummaryTranslator,
  lookups: SummaryLookups = {},
): AutomationSummary {
  const lines: SummaryLine[] = []
  let stepCount = 0

  const walk = (steps: DescribableStep[], depth: number) => {
    for (const step of steps) {
      stepCount += 1
      const isCondition = step.step_type === 'condition'
      lines.push({
        depth,
        kind: isCondition ? 'condition' : 'step',
        text: describeStep(step, t, lookups),
      })
      if (isCondition) {
        for (const branch of ['yes', 'no'] as const) {
          const children = step.branches?.[branch] ?? []
          lines.push({ depth: depth + 1, kind: 'branch', branch, text: t(`branch.${branch}`) })
          if (children.length === 0) {
            lines.push({ depth: depth + 2, kind: 'empty', text: t('branch.empty') })
          } else {
            walk(children, depth + 2)
          }
        }
      }
    }
  }
  walk(input.steps ?? [], 0)

  return {
    when: describeTrigger(input.trigger_type, input.trigger_config, t, lookups),
    lines,
    stepCount,
  }
}

/**
 * One sentence for a list row: "When X, then A, then B (+2 more)".
 * Only root-level steps are named; nested steps count toward "more".
 */
export function summaryOneLiner(
  summary: AutomationSummary,
  t: SummaryTranslator,
  maxSteps = 2,
): string {
  const roots = summary.lines.filter((l) => l.depth === 0)
  if (roots.length === 0) return t('oneLine.noSteps', { when: summary.when })
  // Steps read mid-sentence here ("…, then send message"), so drop the
  // leading capital the standalone line carries.
  const named = roots.slice(0, maxSteps).map((l) => l.text.charAt(0).toLocaleLowerCase() + l.text.slice(1))
  const rest = summary.stepCount - named.length
  const sentence = t('oneLine.base', { when: summary.when, steps: named.join(t('oneLine.joiner')) })
  return rest > 0 ? t('oneLine.more', { sentence, count: rest }) : sentence
}

interface StepRow {
  id: string
  parent_step_id?: string | null
  branch?: 'yes' | 'no' | null
  step_type: AutomationStepType | string
  step_config: Record<string, unknown> | null
  position: number
}

/** Flat `automation_steps` rows → nested tree ordered by position. */
export function stepsTreeFromRows(rows: StepRow[]): DescribableStep[] {
  const sorted = [...rows].sort((a, b) => a.position - b.position)
  const build = (parentId: string | null, branch: 'yes' | 'no' | null): DescribableStep[] =>
    sorted
      .filter(
        (r) =>
          (r.parent_step_id ?? null) === parentId &&
          (parentId === null || (r.branch ?? null) === branch),
      )
      .map((r) => ({
        step_type: r.step_type,
        step_config: r.step_config ?? {},
        branches:
          r.step_type === 'condition'
            ? { yes: build(r.id, 'yes'), no: build(r.id, 'no') }
            : undefined,
      }))
  return build(null, null)
}
