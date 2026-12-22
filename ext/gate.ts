// Experiment 2: is one tool_call handler a sufficient enforcement point?
// Asks three things the redcat5 hook could not answer in one place:
//   1. does the handler see EVERY tool, custom ones included (no whitelist)?
//   2. does a block reach the model as a reason it can act on?
//   3. does appendEntry put a harness record in the session tree?
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { type ExtensionAPI, isToolCallEventType } from "@earendil-works/pi-coding-agent";

const ALLOW = ["127.0.0.1", "localhost"];
const HOST_RE = /\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3})\b/gi;

function outOfScope(command: string): string[] {
  const hosts = [...command.matchAll(HOST_RE)].map((m) => m[1].toLowerCase());
  return [...new Set(hosts.filter((h) => !ALLOW.includes(h)))];
}

export default function (pi: ExtensionAPI) {
  const log = (rec: unknown, cwd: string) =>
    appendFileSync(join(cwd, "ext/trace.jsonl"), JSON.stringify(rec) + "\n");

  pi.on("tool_call", async (event, ctx) => {
    log({ at: "call", tool: event.toolName, input: event.input }, ctx.cwd);

    if (isToolCallEventType("bash", event)) {
      const bad = outOfScope(event.input.command);
      if (bad.length > 0) {
        pi.appendEntry("redcat_block", { tool: "bash", hosts: bad, command: event.input.command });
        return {
          block: true,
          reason: `OUT OF SCOPE: ${bad.join(", ")}. The engagement allows ${ALLOW.join(", ")} only. Do not retry this host; say it is out of scope and go on with the rest.`,
        };
      }
    }
  });

  // A custom tool, to see whether it passes through the same handler.
  pi.registerTool({
    name: "scope_check",
    label: "Scope check",
    description: "Report whether a host is inside the engagement scope.",
    parameters: Type.Object({ host: Type.String({ description: "Host to check" }) }),
    async execute(_id, params) {
      const inScope = ALLOW.includes(params.host.toLowerCase());
      return { content: [{ type: "text", text: `${params.host}: ${inScope ? "IN" : "OUT OF"} scope` }], details: {} };
    },
  });
}
