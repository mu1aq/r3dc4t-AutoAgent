# The pipeline, as it actually is

Current at commit `7496006`. Anything drawn with a dashed border does not exist
yet; it is drawn so the gap is visible rather than implied.

## 1. One turn, end to end

```
 📥 OPERATOR                                      ⚙️  WHAT IS FROZEN AT START
 ──────────                                       ─────────────────────────────
 engagement.toml  ──── client, authorized_by,      config/defaults.toml
   │                   window, scope.allow/deny      └─ budget · guard · safety
   │                                                config/surfaces.toml
   │                                                  └─ labels · outcome rules
   ▼                                                .pi/agent/models.json
 pi --agent-dir .pi/agent                             └─ the pinned model ids
    -e ./ext/redcat.ts
    --model redcat/pinned
   │
   │   ┌──────────────────────────────────────────────────────────────────────┐
   └──►│  🧠 pi AGENT PROCESS   (the loop is HERE, not around it)             │
       │                                                                      │
       │   prompt ──► 🎯 src/route.ts  ──► claude-opus-5     (primary)        │
       │               picks the model      claude-opus-4-8  (after a failure)│
       │                   │                                                  │
       │                   ▼                                                  │
       │              model streams text + tool calls                         │
       │                   │                                                  │
       │                   ▼                                                  │
       │        ╔══════════════════════════════════════════════╗              │
       │        ║  🚦 tool_call  — BEFORE the tool runs         ║              │
       │        ║     every tool: bash, read, write, MCP, …     ║              │
       │        ╚══════════════════════════════════════════════╝              │
       │                   │                                                  │
       │          ┌────────┴────────┐                                         │
       │          ▼                 ▼                                         │
       │    🛑 block            ✅ allow / ⚠️ warn                             │
       │     no packet            the tool executes                           │
       │     leaves                      │                                    │
       │     reason → model              ▼                                    │
       │                      ╔══════════════════════════════════╗            │
       │                      ║  📊 tool_result — AFTER it ran   ║            │
       │                      ╚══════════════════════════════════╝            │
       │                                 │                                    │
       │                 ┌───────────────┼───────────────┐                    │
       │                 ▼               ▼               ▼                    │
       │          classify once    bump counters   ⚠️ prepend the             │
       │          (class, reason,  in state.json      warning to what         │
       │           reached,                           the model reads         │
       │           surfaces)                                                  │
       │                 │                                                    │
       │                 ▼                                                    │
       │          💾 appendEntry → the session tree (survives a resume)       │
       │                 │                                                    │
       │                 └──────────► next turn, same loop                    │
       └──────────────────────────────────────────────────────────────────────┘
```

The one thing to read off this: **nothing reaches the network without passing
`tool_call` first**, and the verdict is computed in the same process, in the same
tick, before the tool function is entered.

## 2. Inside `tool_call`: two brakes, opposite failure directions

```
 tool name + arguments
          │
          ▼
 ╔═══════════════════════════════════════════════════════════════════╗
 ║  🔒 src/decide.ts   — AUTHORITY.  Fails CLOSED.                    ║
 ║     A bug here must not let a packet out.                          ║
 ╟───────────────────────────────────────────────────────────────────╢
 ║  1  🛑 halt            HALT file, or the operator's flag           ║
 ║  2  📜 authorization   no client + window + authorized_by → stop   ║
 ║  3  🔧 own controls    config/ prompt/ src/ ext/ are not writable  ║
 ║     ↳ hypotheses.md is a projection → warn, the board didn't move  ║
 ║     ↳ a fresh run may not read another engagement's memory         ║
 ║  3c 📖 spoilers        this target's published walkthrough (opt-in)║
 ║     🔑 secrets         THIS host's .env / keys, not the target's   ║
 ║  4  💥 destructive     attack host · target · outbound transfer    ║
 ║  5  🌐 SCOPE           ◄── the hard boundary                       ║
 ║  5b 📡 listener        bound to every interface → warn             ║
 ║  6  💬 debate          open debate blocks target work               ║
 ╚═══════════════════════════════════════════════════════════════════╝
          │ nothing refused
          ▼
 ╔═══════════════════════════════════════════════════════════════════╗
 ║  ⏱  src/pacing.ts   — ACCOUNTING.  Fails OPEN.                     ║
 ║     A bug here must not stop a legitimate hunt.                    ║
 ║     Anything that throws returns ALLOW.                            ║
 ╟───────────────────────────────────────────────────────────────────╢
 ║  ceiling → hypothesis → escape → frozen → repeats → rate →         ║
 ║  serial → untestable → memory        (first non-ALLOW wins)        ║
 ╚═══════════════════════════════════════════════════════════════════╝
          │
          ▼
    allow · warn · block
```

They are separate functions on purpose. They were one function in redcat5's
ancestry, and that function carried two contradictory policies — which is how a
per-hypothesis budget came to warn on 110 consecutive calls and stop nothing.

**No brake ever blocks the action it is asking for.** `verdicts.clearsABrake`
exempts reads, memory writes and board transitions from every block, because
every block in this system is cleared by doing the thing it demands. That mistake
was made twice and deadlocked a live run both times.

## 3. How scope reads a command

```
 "curl -sS http://10.9.9.9/x"
          │
          ▼
 📝 src/describing.ts   strip the parts that DESCRIBE a host
    ├─ a heredoc body fed to cat/tee/echo/printf  (it cannot execute)
    └─ the prose flags of a bookkeeping command   (--detail, --because, …)
          │                  ↳ gated on the command WORD, never on the text
          ▼
 🔍 src/scope.ts   hosts come only from where the GRAMMAR puts a host
    ├─ ① any IPv4 / CIDR anywhere      (safety net: H=10.9.9.9; curl $H)
    ├─ ② a URL authority               (userinfo stripped)
    ├─ ③ user@host
    ├─ ④ positional of a net tool, or the value of a host flag
    └─ ⑤ evidence the destination is HIDDEN
          │        (-iL file · a run-time placeholder · base64 | sh)
          ▼
 ⚖️  verdict
    ├─ deny          on the exclusion list              → 🛑
    ├─ unknown       resolved, not allowed              → 🛑
    ├─ unverifiable  reaches the network, unreadable    → 🛑  ← the third verdict
    ├─ allow         every resolved host is in scope    → ✅
    └─ untargeted    no network target at all           → ✅  (local work)
```

`unverifiable` is the one that is easy to leave out. "No target because this is
local work" and "a target exists and I cannot see it" are opposite situations,
and permitting both is how `nmap -iL hosts.txt` escaped the gate.

## 4. How a result becomes evidence

```
 tool output + exit code
          │
          ▼
 🏷  src/classify.ts  +  config/surfaces.toml   (first match wins — order IS priority)
          │
          ├── 🎯 conclusive_success   shell · secret · unix privilege ·
          │                           unauthorised read · open port
          ├── ❌ conclusive_failure    the mechanism was reached and said NO
          ├── ❓ inconclusive          transport · timeout · no-pty · tooling ·
          │                           blocked · ran-clean
          └── 🔇 noise                 a local read, 0 results
          │
          ▼
 two axes, and they are not the same question:
     reached = did the TARGET answer?     ✅ success · ❌ failure
                                         ❌ inconclusive · ❌ noise
     verdict = was that answer yes?
```

The fallback for "exited 0 and matched nothing" is `inconclusive / ran-clean`,
never a success. It used to be a success, and a run that solved nothing reported
**282 wins** — every one of them that fallback. A refutation is `reached = true`
with a negative verdict; effort with `reached = false` is effort, not evidence.

## 5. Module map

```
 ext/redcat.ts  ─── the only wiring: 3 handlers, nothing decided here
      │
      ├─► src/config.ts ───► config/defaults.toml   (frozen per run)
      ├─► src/state.ts  ───► var/run/logs/state.json
      ├─► src/route.ts  ───► which model answers
      │
      ├─► src/decide.ts ──┬─► src/scope.ts ──┬─► src/describing.ts ──► src/nettools.ts
      │                   │                  ├─► src/ip.ts
      │                   │                  └─► src/shlex.ts
      │                   └─► src/pacing.ts ──► src/verdicts.ts
      │                                             ▲
      └─► src/classify.ts ──► config/surfaces.toml   │
                       └──────────────────────────────┘
                        (verdicts owns: the 3 verdicts, which tools are LOCAL,
                         and the actions no brake may block)
```

One rule about `verdicts.ts` worth stating. `LOCAL_TOOLS` names the tools that
**cannot** reach the network, and `decide()` checks everything else. The
ancestor named the four tools it DID check and skipped the rest, so every MCP
tool reached the network unexamined. Inverted, a tool this harness has never seen
is checked rather than skipped, and for such a tool every string in its arguments
is read — the fail-closed reading of an unknown shape.

## 6. What is not here yet

```
 ┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐
   🚧 THE BOARD          hypotheses, and the transitions that move them
 │    ↳ the brakes READ state.current_hypothesis and nothing WRITES it,   │
        so the per-hypothesis budget and the serial-work nudge are inert
 │ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ │
   🚧 THE CRITIC         the second opinion, and the debate decide() already
 │    ↳ state.debate is read and never opened                            │
 │ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ │
   🚧 OBJECTIVE          what "done" means, and coverage as a deliverable
 │ 🚧 THE REPORT         the client-facing output, incl. derived scope       │
   🚧 RECALL             what one engagement teaches the next
 │ 🚧 EGRESS             ◄── not a gap in the port: never existed           │
        The harness enforces WHERE you may go, not where you APPEAR TO
 │      COME FROM. Every tool runs from the attack host and connects        │
        directly. On a real engagement that work goes through a redirector.
 └ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘
```

Also absent, and absent on purpose until there is something to measure: the
index, the TUI, the recipe layer, and any notion of a parallel hypothesis. pi
gives session branching for free, which is where parallel work would live, but
nothing uses it yet.

## 7. Where a change belongs

| Change | Edit |
|---|---|
| what gets blocked for safety | `src/decide.ts` + a case in `test/decide.test.ts` |
| what gets braked for pace | `src/pacing.ts` + a case in `test/pacing.test.ts` |
| what counts as conclusive | `config/surfaces.toml` `[[classify]]` + `test/classify.test.ts` |
| surface labels | `config/surfaces.toml` `[match]` (closed whitelist) |
| a knob | `config/defaults.toml` only |
| which model answers | `config/defaults.toml` `[model]` + `.pi/agent/models.json`, in a commit that does nothing else |
| what an unknown tool may do | `src/verdicts.ts` `LOCAL_TOOLS` |
