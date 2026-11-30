"""Target providers. A provider answers four questions and nothing else:
resolve(target) · start/stop · submit_proof(value).
(`is_complete` is also defined by each provider but is NOT dispatched — callers use
`redcat.objective.complete` directly. Tracked in docs/known_gaps.md.)
HTB used to be welded into redcat4's core (RC2_FLAG_RE lived in the shared lib,
`rc2_solved` meant "two 32-hex values accepted by the HTB v5 API"). Here it is
one file you can ignore.
"""
