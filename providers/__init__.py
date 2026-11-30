"""Target providers. A provider answers four questions and nothing else:
resolve(target) · start/stop · submit_proof(value), plus the optional
info/active/reset actions `redcat target` exposes.

"Done" is NOT a provider question: `redcat.objective` owns it, because the objective
belongs to the engagement rather than to the platform. An `is_complete` that each
provider defined and nothing dispatched was removed.
HTB used to be welded into redcat4's core (RC2_FLAG_RE lived in the shared lib,
`rc2_solved` meant "two 32-hex values accepted by the HTB v5 API"). Here it is
one file you can ignore.
"""
