import { Plugin } from "@opencode/plugin"
import { ADR_PROMPT_VERSION } from "./prompt.js"
import { estimateTokens, fillPrompt, guard, redact, requestBudget, serialize, type MessageLike, type SizingOptions } from "./adr.js"

export * from "./adr.js"
export { ADR_PROMPT, ADR_PROMPT_VERSION } from "./prompt.js"

export interface ModelRef {
  readonly id: string
  readonly providerID: string
  readonly variant?: string
}

export interface AdrHandoffOptions extends SizingOptions {
  /** Model that writes the handoff. Defaults to the session's model for the compaction request. */
  readonly model?: ModelRef
  /** Characters kept from each tool call or result. Default 2500. */
  readonly toolLimit?: number
}

export type GenerateText = (input: { prompt: string; model?: ModelRef | null }) => Promise<{ text: string }>

export interface HandoffResult {
  readonly summary: string
  readonly metadata: Record<string, unknown>
}

/**
 * Write one ADR handoff with the guard: a near-empty or template-echo first attempt is retried once at 2 x budget. Returns undefined
 * when both attempts fail the guard or the model call throws, so the caller keeps its own (built-in) compaction and
 * the history is never replaced by an empty handoff.
 */
export async function writeHandoff(
  messages: ReadonlyArray<MessageLike>,
  generate: GenerateText,
  model: ModelRef | undefined,
  options: AdrHandoffOptions = {},
): Promise<HandoffResult | undefined> {
  const { text: history, turns } = serialize(messages, options.toolLimit ?? 2500)
  if (!history) return undefined
  const historyTokens = estimateTokens(history)
  const budget = requestBudget(historyTokens, options)
  const lengthRatio = options.lengthRatio ?? 1
  const n = messages.some((m) => m.content.some((p) => p.type === "compaction")) ? "2+" : 1
  const attempt = async (b: number) => {
    const prompt = `${fillPrompt(b, historyTokens, turns, n)}\n\n---\n\nConversation to compact:\n\n${history}`
    return (await generate({ prompt, model: model ?? null })).text ?? ""
  }
  try {
    let used = budget
    let text = await attempt(budget)
    let retried = false
    const failed = (t: string, b: number) => ["near_empty", "template_echo"].includes(guard(t, b, lengthRatio))
    if (failed(text, budget)) {
      retried = true
      used = budget * 2
      text = await attempt(used)
      if (failed(text, used)) return undefined
    }
    const summary = redact(text.trim())
    return {
      summary,
      metadata: {
        adrHandoff: {
          version: ADR_PROMPT_VERSION,
          historyTokens,
          budget: used,
          handoffTokens: estimateTokens(summary),
          retried,
          overLong: guard(summary, used, lengthRatio) === "over_long",
        },
      },
    }
  } catch {
    return undefined
  }
}

export default Plugin.define({
  id: "adr-context-handoff",
  setup: async (ctx) => {
    const options = (ctx.options ?? {}) as AdrHandoffOptions
    const generate: GenerateText = (input) => ctx.experimental.generate.text(input)
    await ctx.session.hook("compaction", async (event) => {
      if (event.result) return // another hook already supplied a summary
      const model = options.model ?? { id: String(event.model.id), providerID: String(event.model.providerID) }
      const result = await writeHandoff(event.messages as ReadonlyArray<MessageLike>, generate, model, options)
      if (result) event.result = { summary: result.summary, metadata: result.metadata }
    })
  },
})
