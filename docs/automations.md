# Automations: how they read and how to extend them

An automation is **one trigger** ("when …") followed by **a list of steps**
("then …"). A *Condition* step splits into a **Yes** and a **No** branch,
and each branch is again a list of steps. That is the whole model — keep
new features inside it so admins never have to learn a second concept.

## Plain-language summary

Every automation is described in everyday language by
`src/lib/automations/describe.ts`:

| Where | What the admin sees |
| --- | --- |
| Automations list | One line per card: *"Saat pesan pertama, lalu Kirim pesan “Halo…”, lalu Beri tag Baru (+1 langkah lagi)"* |
| Template cards | What the starter template will do before you pick it |
| Builder | The **Ringkasan alur** panel above the canvas, updated live while editing, with tag / agent / field names resolved |

Text lives in `messages/<locale>.json` under `Automations.summary`, so the
wording can be tuned without touching code.

## Adding a new step type

1. **Type** – add the id to `AutomationStepType` and its config interface
   in `src/types/index.ts`.
2. **Engine** – handle it in `runStep` in `src/lib/automations/engine.ts`.
3. **Validation** – add rules to `src/lib/automations/validate.ts` so an
   incomplete step blocks activation with a clear message.
4. **Builder** – add icon/label to `STEP_META`, the id to `ADDABLE_STEPS`,
   a blank config to `blankConfig` and an editor to `StepEditor` in
   `src/components/automations/automation-builder.tsx`.
5. **Summary** – add a `case` to `describeStep` in
   `src/lib/automations/describe.ts` and a sentence under
   `Automations.summary.steps` in **all five** locale files (the
   `messages.test.ts` parity test fails otherwise).
6. **Tests** – extend `describe.test.ts`, `validate.test.ts` and
   `engine.test.ts`.

## Adding a new trigger

Same pattern: `AutomationTriggerType` → engine dispatch
(`runAutomationsForTrigger` callers) → `TRIGGER_OPTIONS` / `TriggerCard`
in the builder → `TRIGGER_META` pill colour → `describeTrigger` +
`Automations.summary.when.<id>` → `Automations.builder.triggers.<id>`.

## Adding a starter template

Add an entry to `AUTOMATION_TEMPLATES` in
`src/lib/automations/templates.ts` (text in `StarterAutomations.*`) and
to `TEMPLATE_ORDER` / `TEMPLATE_ICON` on the list page. Its summary on the
template card is generated automatically.

## Automations vs. Flows

* **Automations** – background rules (tag, assign, wait, follow up).
* **Flows** – an interactive chat menu drawn on a canvas (buttons, lists,
  collect input, hand off to an agent). Use a flow when the customer
  answers questions; use an automation for everything that just happens.
