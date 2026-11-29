import { describe, expect, test } from "bun:test"
import plugin, { guard, redact, requestBudget, serialize, writeHandoff, fillPrompt, type MessageLike } from "../src/index"

const good = (extra = "") =>
  "## ADR Context Handoff\n### Decisions Made (ADR)\n- x\n### Thresholds & Limits\n### Exact Values Ledger\n- port = 8443\n### Open Questions / Next Steps\n- y\n" +
  "detail ".repeat(400) + extra

const messages: MessageLike[] = [
  { role: "system", content: [{ type: "text", text: "repo conventions (skipped)" }] },
  { role: "user", content: [{ type: "text", text: "Move the service to port 8443 and alert below 20%." }] },
  {
    role: "assistant",
    content: [
      { type: "reasoning", text: "hidden (skipped)" },
      { type: "tool-call", id: "1", name: "bash", input: { command: "ss -ltnp" } },
      { type: "text", text: "Done." },
    ],
  },
  { role: "tool", content: [{ type: "tool-result", id: "1", name: "bash", result: { type: "text", value: "LISTEN 0.0.0.0:8443" } }] },
]

describe("sizing", () => {
  test("floor is applied after length correction for 20K+ histories", () => {
    expect(requestBudget(28000, { budgetRatio: 0.03, lengthRatio: 1.61 })).toBe(2000)
  })
  test("short histories use the ratio rule", () => {
    expect(requestBudget(8000)).toBe(400)
    expect(requestBudget(15000, { lengthRatio: 2 })).toBe(300)
  })
  test("window cap wins over the floor", () => {
    expect(requestBudget(30000, { window: 32000 })).toBe(1600)
  })
})

describe("guard", () => {
  test("near-empty and missing headings", () => {
    expect(guard(".", 2000)).toBe("near_empty")
    expect(guard("## ADR Context Handoff\n### Decisions\n" + "y".repeat(2000), 2000)).toBe("near_empty")
  })
  test("template echo is rejected", () => {
    const echo = good() + "\n- The objective, in one or two sentences.\n- <what> = <value>\n"
    expect(guard(echo, 1000)).toBe("template_echo")
    expect(guard(good() + "\n- port = 8443 (was 8080)\n", 1000)).toBe("ok")
  })
  test("ok and over-long against the expected length", () => {
    expect(guard(good(), 1000)).toBe("ok")
    expect(guard(good("z".repeat(8000)), 1000)).toBe("over_long")
    expect(guard(good("z".repeat(8000)), 1000, 3)).toBe("ok")
  })
})

describe("redact", () => {
  // Obviously fake values, built at runtime so the source holds no credential-shaped literal.
  const fakeKey = "xai" + "-" + "FAKE".repeat(6)
  const fakeGh = "ghp" + "_" + "FAKE".repeat(9)
  test("drops credentials, keeps commit hashes and IDs", () => {
    const out = redact(`export K=${fakeKey}\ntoken ${fakeGh}\ncommit 0123456789abcdef0123456789abcdef01234567\nid 00000000-0000-4000-8000-000000000000`)
    expect(out).not.toContain(fakeKey)
    expect(out).not.toContain(fakeGh)
    expect(out).toContain("0123456789abcdef0123456789abcdef01234567")
    expect(out).toContain("00000000-0000-4000-8000-000000000000")
  })
})

describe("serialize", () => {
  test("keeps user, assistant text and tool I/O; skips system and reasoning", () => {
    const { text, turns } = serialize(messages)
    expect(turns).toBe(1)
    expect(text).toContain("port 8443")
    expect(text).toContain("[tool_call bash]")
    expect(text).toContain("[tool_result bash] LISTEN 0.0.0.0:8443")
    expect(text).not.toContain("skipped")
  })
  test("prompt is filled", () => {
    const p = fillPrompt(2000, 28000)
    expect(p).toContain("Writing guide")
    expect(p).toContain("8000 characters")
    expect(p).not.toContain("{budget}")
  })
})

describe("writeHandoff", () => {
  test("retries a near-empty handoff once at 2x budget", async () => {
    const seen: string[] = []
    const replies = [".", good()]
    const r = await writeHandoff(messages, async ({ prompt }) => (seen.push(prompt), { text: replies.shift()! }), undefined)
    expect(r?.summary).toContain("ADR Context Handoff")
    expect((r?.metadata.adrHandoff as { retried: boolean }).retried).toBe(true)
    expect(seen[1]).toContain("800 tokens")
  })
  test("retries a template echo, then falls back if it echoes again", async () => {
    const echo = good() + "\n- The objective, in one or two sentences.\n- <what is pending> | owner: x\n"
    const replies = [echo, good()]
    const ok = await writeHandoff(messages, async () => ({ text: replies.shift()! }), undefined)
    expect((ok?.metadata.adrHandoff as { retried: boolean }).retried).toBe(true)
    expect(await writeHandoff(messages, async () => ({ text: echo }), undefined)).toBeUndefined()
  })
  test("falls back (undefined) when the guard fails twice or the call throws", async () => {
    expect(await writeHandoff(messages, async () => ({ text: "ok" }), undefined)).toBeUndefined()
    expect(await writeHandoff(messages, async () => { throw new Error("boom") }, undefined)).toBeUndefined()
  })
})

describe("plugin", () => {
  test("registers a compaction hook that supplies the summary", async () => {
    let hook: ((e: any) => Promise<void>) | undefined
    const ctx: any = {
      options: {},
      experimental: { generate: { text: async () => ({ text: good() }) } },
      session: { hook: async (name: string, cb: any) => { if (name === "compaction") hook = cb; return { dispose: async () => {} } } },
    }
    await plugin.setup(ctx)
    const event: any = { messages, model: { id: "m", providerID: "p" } }
    await hook!(event)
    expect(event.result.summary).toContain("Exact Values Ledger")
  })
})
