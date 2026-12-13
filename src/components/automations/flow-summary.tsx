"use client"

import { useState } from "react"
import { useTranslations } from "next-intl"
import { BookOpenText, ChevronDown, CornerDownRight, GitBranch, Zap } from "lucide-react"

import type { AutomationSummary } from "@/lib/automations/describe"
import { cn } from "@/lib/utils"

/**
 * Plain-language "When … → then …" view of an automation. Read-only:
 * editing still happens on the canvas; this panel just mirrors it so a
 * non-technical admin can check what will happen before saving.
 */
export function FlowSummary({
  summary,
  className,
  defaultOpen = true,
}: {
  summary: AutomationSummary
  className?: string
  defaultOpen?: boolean
}) {
  const t = useTranslations("Automations.summary")
  const [open, setOpen] = useState(defaultOpen)
  // Number real steps (not branch headers / "do nothing" markers).
  const numbers: number[] = []
  summary.lines.reduce((n, line) => {
    const isStep = line.kind === "step" || line.kind === "condition"
    numbers.push(isStep ? n + 1 : n)
    return isStep ? n + 1 : n
  }, 0)

  return (
    <section
      className={cn(
        "w-full rounded-xl border border-primary/25 bg-card/95 shadow-sm backdrop-blur",
        className,
      )}
      aria-label={t("panelTitle")}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-4 py-3 text-left"
        aria-expanded={open}
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
          <BookOpenText className="h-4 w-4" />
        </span>
        <span className="flex-1 text-sm font-semibold text-foreground">{t("panelTitle")}</span>
        <span className="text-xs text-muted-foreground">{open ? t("hide") : t("show")}</span>
        <ChevronDown
          className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")}
        />
      </button>

      {open && (
        <div className="space-y-3 border-t border-border px-4 pb-4 pt-3">
          <p className="text-xs text-muted-foreground">{t("panelHint")}</p>

          <div className="flex items-start gap-2 rounded-lg bg-primary/10 px-3 py-2">
            <Zap className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" />
            <div className="min-w-0">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-primary">
                {t("whenLabel")}
              </div>
              <div className="text-sm text-foreground">{summary.when}</div>
            </div>
          </div>

          {summary.lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noSteps")}</p>
          ) : (
            <ol className="space-y-1.5">
              {summary.lines.map((line, i) => {
                const indent = { paddingLeft: `${line.depth * 14}px` }
                if (line.kind === "branch") {
                  return (
                    <li key={i} style={indent} className="flex items-center gap-1.5 pt-1">
                      <CornerDownRight className="h-3.5 w-3.5 text-muted-foreground" />
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[11px] font-semibold",
                          line.branch === "yes"
                            ? "bg-status-good/15 text-status-good"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {line.text}
                      </span>
                    </li>
                  )
                }
                if (line.kind === "empty") {
                  return (
                    <li key={i} style={indent} className="text-xs italic text-muted-foreground">
                      {line.text}
                    </li>
                  )
                }
                return (
                  <li key={i} style={indent} className="flex items-start gap-2">
                    <span
                      className={cn(
                        "mt-0.5 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums",
                        line.kind === "condition"
                          ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                          : "bg-primary/15 text-primary",
                      )}
                    >
                      {line.kind === "condition" ? <GitBranch className="h-3 w-3" /> : numbers[i]}
                    </span>
                    <span className="min-w-0 break-words text-sm text-foreground">{line.text}</span>
                  </li>
                )
              })}
            </ol>
          )}
        </div>
      )}
    </section>
  )
}
