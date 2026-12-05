# opencode-adr-context-handoff

An opencode (V2 plugin API) plugin that replaces the compaction summary with the
[ADR Context Handoff v2.3.3](https://github.com/johnstonjay/portable-ai-skills/tree/main/context-handoff-adr)
prompt and guards against empty or template-echo handoffs.

The handoff has seven sections: Context/Goal, Decisions Made (ADR), Thresholds & Limits, Exact Values
Ledger, Errors & Workarounds, Key State, and Open Questions / Next Steps. Each decision carries a Rationale, changed values are written as
`current (was old)`, errors as `error -> fix`, and credentials as `<redacted>`.

## Install

```sh
opencode plugin add github:johnstonjay/opencode-adr-context-handoff
```

or in `opencode.jsonc`:

```jsonc
{
  "plugins": [
    {
      "package": "github:johnstonjay/opencode-adr-context-handoff",
      "options": { "lengthRatio": 1.0, "requestFloor": 2000 }
    }
  ]
}
```

## What it does

On the `compaction` session hook it:

1. Flattens the request messages into a transcript (user and assistant text, tool calls and results cut
   to 2,500 characters each, any previous handoff so it gets merged rather than stacked). System
   messages, reasoning and media are left out.
2. Sizes the request: `clamp(0.04 x history, 400, 0.05 x window) / lengthRatio`, then at least 2,000
   tokens for histories of 20K+ tokens. The floor is applied last.
3. Writes the handoff with `ctx.experimental.generate.text`, using the session's model unless
   `options.model` is set.
4. Guard: if the handoff is under `max(80, 0.15 x budget)` tokens, is missing two of the required
   headings, or copies two or more of the prompt's placeholder or example lines (template echo), it
   retries once at twice the budget. If that also fails, or the model call throws, the
   plugin does nothing and opencode's built-in compaction runs. A handoff longer than
   `1.25 x budget x lengthRatio` is only flagged in metadata, never shortened by a second pass.
5. Redacts credential-shaped strings and sets `event.result`, which skips opencode's own summary request.

If another plugin has already set `event.result`, this one leaves it alone.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `model` | session model | `{ "id", "providerID" }` of the model that writes the handoff |
| `budgetRatio` | 0.04 | target handoff size as a share of the history |
| `budgetFloor` | 400 | smallest target for short histories |
| `window` / `budgetCapFraction` | unset / 0.05 | cap the target at a share of the context window |
| `lengthRatio` | 1.0 | measured actual/requested length for your model (see `calibrate.py` in the skills repo) |
| `requestFloor` / `realMinHistory` | 2000 / 20000 | minimum request for real-size histories |
| `toolLimit` | 2500 | characters kept per tool call or result |

## Benchmark

From the skills repo (one model, grok-4.7, 3 real sessions of 26-30K tokens, 16 recall questions each,
10 runs per arm per session): no compaction 14.17/16, v2.2 at a 2,000-token request 11.30, v2.3 at
2,000 12.47 (+1.17, 95% CI +0.55 to +1.87). Most of that gain is length: v2.3 makes the model write
about 1.6x the request, and v2.2 asked for the same output length scores the same. 0 empty handoffs and
0 credential leaks in 177 compactions. v2.3.1 adds a Rationale to each decision and scored 12.28 on
the same bench, a tie with v2.3 (-0.18, CI -0.85 to +0.47) at the same length. v2.3.3 ends the prompt with a short
writing guide (what to record, what to skip); in the skills repo's tests it raised Haiku 5.5 by 0.53 facts of 18
(95% interval 0.10 to 0.97) and changed Fable, Opus and Sonnet by +0.12 (0.00 to 0.24). One model and three sessions; measure your own `lengthRatio`.
Full method and numbers: `benchmarks/context-handoff-adr/` in the skills repo.

## Notes

- `ctx.experimental.generate` is marked experimental in `@opencode/plugin`; this targets 2.4.x.
- The handoff is written in one stateless call with the prompt and transcript together, not in the
  session's own request, so provider prompt caching does not apply.

## Develop

```sh
npm install
npm run typecheck
bun test
npm run build
```

The npm overrides in this checkout keep the lockfile on patched versions of `cross-spawn`,
`glob`, `minimatch`, and `tar` while the OpenCode SDK still brings in older versions.
These overrides apply when this repository is the npm project root, not when it is installed
as a dependency. Remove them once an upstream SDK update passes `npm audit` without them.

MIT. See LICENSE.
