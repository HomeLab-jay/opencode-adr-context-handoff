import { ADR_PROMPT } from "./prompt.js"

/** Token estimate used throughout the skill: characters / 4. */
export const estimateTokens = (text: string): number => Math.round((text ?? "").length / 4)

export interface SizingOptions {
  /** Handoff target as a share of the history being compacted. Default 0.04. */
  readonly budgetRatio?: number
  /** Smallest target for short histories. Default 400. */
  readonly budgetFloor?: number
  /** Largest target as a share of the context window. Used only when `window` is set. Default 0.05. */
  readonly budgetCapFraction?: number
  /** Context window in tokens, if known. */
  readonly window?: number
  /** Measured actual / requested handoff length for this model and prompt. Default 1.0. */
  readonly lengthRatio?: number
  /** Request floor for real histories, applied LAST (after length correction). Default 2000. */
  readonly requestFloor?: number
  /** History size at which the request floor applies. Default 20000. */
  readonly realMinHistory?: number
}

/**
 * The `{budget}` to send: clamp(ratio x H, floor, cap x W) / length_ratio, then max(requestFloor, ...) for histories of
 * 20K+ tokens. The floor is applied last so a length correction can never push a real-session request below it.
 */
export function requestBudget(historyTokens: number, o: SizingOptions = {}): number {
  const ratio = o.budgetRatio ?? 0.04
  const floor = o.budgetFloor ?? 400
  const cap = o.window ? (o.budgetCapFraction ?? 0.05) * o.window : Infinity
  const lengthRatio = o.lengthRatio && o.lengthRatio > 0 ? o.lengthRatio : 1
  let request = Math.min(Math.max(ratio * historyTokens, floor), cap) / lengthRatio
  if (historyTokens >= (o.realMinHistory ?? 20000)) request = Math.max(request, Math.min(o.requestFloor ?? 2000, cap))
  return Math.round(request)
}

export function fillPrompt(budget: number, historyTokens: number, turns: number | string = "?", n: number | string = 1) {
  return ADR_PROMPT.replaceAll("{budget}", String(budget))
    .replaceAll("{chars}", String(budget * 4))
    .replaceAll("{history}", String(historyTokens))
    .replaceAll("{count}", String(turns))
    .replaceAll("{n}", String(n))
}

export const REQUIRED_HEADINGS = ["ADR Context Handoff", "Decisions", "Exact Values Ledger", "Open Questions"] as const

export type GuardState = "near_empty" | "template_echo" | "over_long" | "ok"

/** Literal template lines (v2.3.2) and writing-guide examples (v2.3.3). Two or more in a handoff = an echoed prompt. */
export const TEMPLATE_ECHO_MARKERS = [
  "the objective, in one or two sentences.",
  "one line per decision: **decision:** what stands now",
  "<what> = <value>",
  "<what> = <current> (was <first>",
  "<what failed> (<exact error or cause>)",
  "<what is pending> | owner:",
  "<what it governs>: <condition> <value with unit>",
  "one line per workstream: done, in progress, or blocked, naming files or artifacts",
  "standing rules and user preferences: one line each, in the user's words.",
  "sweep the whole history, not only the final turns, for everything still unfinished",
  "resize with libvips lanczos3",
  "re-ran with --cacert certs/lab-ca.pem",
  "30d is already the default, so setting it would free no disk",
] as const

export function isTemplateEcho(text: string, minHits = 2): boolean {
  const lower = (text ?? "").toLowerCase()
  return TEMPLATE_ECHO_MARKERS.filter((m) => lower.includes(m)).length >= minHits
}

/**
 * Handoff guard. near_empty: under max(80, 0.15 x B) tokens or missing 2+ required headings. template_echo: the
 * model copied the prompt's placeholders or examples instead of session state. Both: retry once at 2 x B.
 * over_long: over 1.25 x B x lengthRatio (flag only; never run a second "shorten it" pass).
 */
export function guard(text: string, budget: number, lengthRatio = 1): GuardState {
  const tokens = estimateTokens(text)
  const missing = REQUIRED_HEADINGS.filter((h) => !(text ?? "").includes(h)).length
  if (tokens < Math.max(80, 0.15 * budget) || missing >= 2) return "near_empty"
  if (isTemplateEcho(text)) return "template_echo"
  if (tokens > 1.25 * budget * lengthRatio) return "over_long"
  return "ok"
}

// Named credential shapes only, so commit hashes, file IDs, checksums and UUIDs survive.
const NAMED_SECRET = new RegExp(
  [
    String.raw`\b(?:password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token)\s*[:=]\s*\S+`,
    String.raw`\bbearer\s+[A-Za-z0-9._~+/=-]{16,}`,
    String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)`,
    String.raw`AGE-SECRET-KEY-1[0-9A-Z]{20,}`,
    String.raw`\bAKIA[0-9A-Z]{16}\b`,
    String.raw`\bgh[pousr]_[A-Za-z0-9]{30,}`,
    String.raw`\bgithub_pat_[A-Za-z0-9_]{30,}`,
    String.raw`\bglpat-[A-Za-z0-9_-]{20,}`,
    String.raw`\bsk-[A-Za-z0-9_-]{20,}`,
    String.raw`\bxai-[A-Za-z0-9_-]{20,}`,
    String.raw`\bxox[abposr]-[A-Za-z0-9-]{10,}`,
    String.raw`\bAIza[0-9A-Za-z_-]{35}\b`,
    String.raw`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*`,
  ].join("|"),
  "gi",
)
const B64_RUN = /[A-Za-z0-9+/]{40,}={0,2}/g
const isEncodedKey = (run: string) =>
  (run.includes("+") || run.endsWith("=")) && /[A-Z]/.test(run) && /[a-z]/.test(run) && /\d/.test(run)

/** Replace credential-shaped strings with `<redacted>` and keep the rest of the line. */
export function redact(text: string): string {
  return (text ?? "").replace(NAMED_SECRET, "<redacted>").replace(B64_RUN, (m) => (isEncodedKey(m) ? "<redacted>" : m))
}

/** Minimal structural view of an opencode request message (see `@opencode/ai` LLM.Message). */
export interface MessageLike {
  readonly role: string
  readonly content: ReadonlyArray<{ readonly type: string; readonly [key: string]: unknown }>
}

const clip = (s: string, limit: number) => (s.length > limit ? s.slice(0, limit) + " ...[cut]" : s)
const stringify = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v) ?? "")

/**
 * Flatten the request messages into a transcript. System messages are skipped (opencode delivers instructions to the
 * next agent separately), reasoning and media are skipped, tool calls and results are kept and cut at `toolLimit`
 * characters, and a previous compaction summary is kept so the new handoff merges it instead of stacking.
 */
export function serialize(messages: ReadonlyArray<MessageLike>, toolLimit = 2500): { text: string; turns: number } {
  const blocks: string[] = []
  let turns = 0
  for (const m of messages) {
    if (m.role === "system") continue
    const out: string[] = []
    for (const part of m.content) {
      switch (part.type) {
        case "text":
          out.push(String(part.text ?? ""))
          break
        case "tool-call":
          out.push(`[tool_call ${String(part.name)}] ${clip(stringify(part.input), toolLimit)}`)
          break
        case "tool-result": {
          const result = part.result as { type?: string; value?: unknown } | undefined
          out.push(`[tool_result ${String(part.name)}${result?.type === "error" ? " error" : ""}] ${clip(stringify(result?.value), toolLimit)}`)
          break
        }
        case "compaction":
          if (typeof part.text === "string") out.push(`[previous handoff]\n${part.text}`)
          break
      }
    }
    const body = out.join("\n").trim()
    if (!body) continue
    if (m.role === "user") turns++
    blocks.push(`### ${m.role}\n${body}`)
  }
  return { text: blocks.join("\n\n"), turns }
}
