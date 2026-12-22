# redcat6

A red-team harness built on [pi](https://pi.dev) rather than around `claude -p`.

Lineage: redcat1-5 (`redcat5` branch of this repository). redcat5's defect was
not its reasoning layer but where its control lived. `claude -p` is a black box,
so observation and enforcement were pushed outside the loop: a hook subprocess
ran twice per tool call, the board was state the model had to update by hand
with CLI subcommands, and a brake could only refuse. The agent's own spend
figure and the enforced one drifted 24x apart on the same hypothesis.

pi loads an extension into the agent process. `tool_call` fires before every
tool runs, for built-in, custom and MCP tools alike, and can block or rewrite
the arguments; `tool_result` can rewrite what the model sees; `appendEntry`
writes harness records into the session tree. That is the loop ownership
redcat5 never had.

## Verified so far

`ext/gate.ts` is an experiment, not the design. It establishes:

- a `tool_call` handler sees every tool with no allow list to maintain, which
  closes by construction the hole redcat5 left open for MCP tools;
- `block` stops the call before any packet leaves and its reason reaches the
  model verbatim, which then complies rather than retrying;
- `appendEntry` persists a harness record in the session file.

Run it: `pi -p -e ./ext/gate.ts "<prompt>"`.
