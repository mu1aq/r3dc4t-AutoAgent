// Smoke test: does a tool_call handler see every tool, before it runs?
// Writes one JSON line per tool call to ext/trace.jsonl. Blocks nothing.
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    appendFileSync(
      join(ctx.cwd, "ext/trace.jsonl"),
      JSON.stringify({ at: "call", tool: event.toolName, input: event.input }) + "\n",
    );
  });

  pi.on("tool_result", async (event, ctx) => {
    appendFileSync(
      join(ctx.cwd, "ext/trace.jsonl"),
      JSON.stringify({ at: "result", tool: event.toolName, isError: event.isError }) + "\n",
    );
  });
}
