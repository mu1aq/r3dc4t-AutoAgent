---
name: redcat
description: Route r3dc4t-AutoAgent (red-team operator) to the one reference, probe or recipe that answers a specific open question — what an error or protocol means, how to design a test that falsifies a hypothesis, or how to get a mechanically fiddly step (request signing, ticket handling, PTY upgrade, encoding) right. Use when you hit something you do not know. Not a playbook library: it contains no attack procedures.
allowed-tools: Read, Grep, Glob, Bash, WebSearch, WebFetch
---

# Routing

Route by **the question you have**, never by the service in front of you. "This
is SMB" is not a question; "this returned STATUS_ACCESS_DENIED and I do not know
whether that refutes my hypothesis" is.

Read the one file that matches. Do not read several, and do not read a file
because it sounds related to the target — that is how you end up executing
someone else's plan instead of your own.

| Your question | Read |
|---|---|
| What does this error/status actually mean — did the mechanism refuse me, or never hear me? | `reference/errors.md` |
| What is this port/protocol capable of, and what does a given response prove? | `reference/protocols.md` |
| What does this artifact (token, ticket, hash, cert, header) contain and imply? | `reference/artifacts.md` |
| What does this tool's flag really do (and what does its absence change)? | `reference/tooling.md` |
| How do I design a test that would actually falsify my hypothesis? | `probes/falsify.md` |
| I have a position; what reduces uncertainty about what it can reach? | `probes/position.md` |
| Is this surface genuinely dead, or did I never reach it? | `probes/conclusiveness.md` |
| The idea is right but the mechanics keep failing (signing, encoding, tickets, PTY) | `recipes/` — pick by filename |
| A handler or shell dies at startup, or the shell has no usable PTY | `recipes/reverse-shell-handler.md` |

Nothing matches? Then this is not a lookup — it is research. Use WebSearch for
the mechanism (vendor changelog, the fix commit, the protocol spec), or delegate
to the `researcher` sub-agent.

## What lives here, and what deliberately does not

- `reference/` — **facts only.** Semantics, meanings, implications. No ordering,
  no "next step", no technique chains.
- `probes/` — **questions, not answers.** Each probe states what it would reduce
  uncertainty about, and what each possible outcome rules in or out.
- `recipes/` — **mechanics only**, and only for steps that are fiddly rather than
  clever: request signing, credential-cache handling, shell upgrades, encoding
  edge cases. A recipe is admitted here only when the failure it fixes was
  *mechanical*. A failure of judgement never becomes a recipe, because a recipe
  would replace the judgement you are supposed to be exercising.

There are no attack playbooks in this system. If you want one, what you actually
want is to understand the target better.
