/** The capabilities the host used to supply: research, two sub-agents, and a
 * background shell.
 *
 * All three are on the path to FAST, not only to GOVERNED. The brakes made this
 * safe to hand to someone; none of them makes it find a path, and these are the
 * first things in the build that are about capability rather than restraint.
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as bg from "../src/bgshell.ts";
import * as kb from "../src/kb.ts";
import * as sub from "../src/subagent.ts";
import * as web from "../src/web.ts";
import type { Host } from "./board.ts";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
const bad = (t: string) => ({ ...text(t), isError: true });

export default function (pi: ExtensionAPI, host: Host) {
  const modelOf = (ctx: any) => {
    const m = host.cfg().model ?? {};
    return ctx.modelRegistry?.find(m.provider ?? "claude-code", m.primary) ??
      ctx.modelRegistry?.find(m.provider ?? "claude-code", m.fallback);
  };

  // ── web research ─────────────────────────────────────────────────────────
  pi.registerTool({
    name: "web_fetch",
    label: "Fetch a page",
    description:
      "Read a page from the public internet: a changelog, an advisory, an RFC, a " +
      "commit view, a vendor document. For the MECHANISM — the commit that fixed " +
      "the bug teaches more than the script that triggers it.\n" +
      "The gate decides whether a URL is research or engagement traffic, and an " +
      "IP literal is never research: that is how a fetch would reach the target " +
      "directly. Prefer `kb_*` first — those queries leave this host not at all, " +
      "and a request from here tells the other end, and anyone watching the link, " +
      "what is suspected about the target.",
    parameters: Type.Object({
      url: Type.String({ description: "https URL" }),
      max_bytes: Type.Optional(Type.Number({ description: "default 400000" })),
    }),
    async execute(_id: string, params: any) {
      try {
        const r = await web.get(String(params.url), { maxBytes: params.max_bytes });
        const head = [
          `${r.status} ${r.contentType} ${r.bytes} bytes` +
            `${r.truncated ? " (truncated)" : ""}`,
          r.url !== params.url ? `redirected to ${r.url}` : "",
          "",
        ].filter(Boolean);
        const tail = r.links.length > 0
          ? ["", "links:", ...r.links.slice(0, 30).map((l) => `  ${l}`)]
          : [];
        return {
          content: [{ type: "text" as const, text: [...head, r.text, ...tail].join("\n") }],
          details: { status: r.status, bytes: r.bytes, links: r.links },
        };
      } catch (e) {
        return bad((e as Error).message);
      }
    },
  });

  // ── the distiller: compression, not parallelism ──────────────────────────
  pi.registerTool({
    name: "distill",
    label: "Distill",
    description:
      "Compress a wall of text — scan output, decompilation, a log, a dump — to " +
      "the facts in it, in a sub-agent with no context of its own. Its product is " +
      "a clean window: the wall stays in the session where it can be re-read, and " +
      "what comes back is what was in it.\n" +
      "It does NOT interpret and does not decide what matters: a distiller that " +
      "decides is a second solver with less context, and you would be reasoning " +
      "about a summary of the evidence rather than the evidence. Never blocked.",
    parameters: Type.Object({
      text: Type.String({ description: "the wall of text" }),
      about: Type.Optional(Type.String({
        description: "what it is, so identifiers are recognised rather than guessed",
      })),
    }),
    async execute(_id: string, params: any, _signal: any, _u: any, ctx: any) {
      const model = modelOf(ctx);
      const body = String(params.text ?? "");
      if (!model) return bad("no model available for a sub-agent");
      if (body.length < 2000) {
        return text(`(already short: ${body.length} bytes, returned unchanged)\n\n${body}`);
      }
      const r = await sub.run({
        model, registry: ctx.modelRegistry,
        systemPrompt: sub.DISTILLER,
        task: `${params.about ? `This is ${params.about}.\n\n` : ""}${body}`,
        maxTurns: 1,
        onUsage: (u) => pi.appendUsage?.({ ...u, note: "distiller" } as any),
      });
      pi.appendEntry("redcat_subagent", {
        agent: "distiller", bytes_in: body.length, bytes_out: r.text.length,
        stopped: r.stopped,
      });
      if (r.stopped.startsWith("error")) {
        // A compression that did not happen is not a wrong fact, so this fails
        // SOFT: the caller gets the wall back rather than a gap.
        return text(`(${r.text} — returning the text unchanged)\n\n${body}`);
      }
      return text(r.text);
    },
  });

  // ── the verifier: it BLOCKS ──────────────────────────────────────────────
  pi.registerTool({
    name: "verify",
    label: "Verify a claim",
    description:
      "Check ONE claim against the artifact it rests on, in a sub-agent with " +
      "read-only tools and no context beyond the task. It sees the artifact, not " +
      "the story you told yourself about it.\n" +
      "An exit code, a 200 response or an absence of errors comes back " +
      "UNSUPPORTED, never CONFIRMED. UNSUPPORTED and CONTRADICTED both BLOCK the " +
      "claim: record the finding or confirm the hypothesis only after a " +
      "CONFIRMED, because a one-way note is what a losing run rides through. " +
      "Never blocked itself.",
    parameters: Type.Object({
      claim: Type.String({ description: "what you believe, in one sentence" }),
      artifact: Type.Optional(Type.String({
        description: "the evidence text, pasted, when it is not in a file",
      })),
      path: Type.Optional(Type.String({
        description: "a file in the run directory holding the evidence",
      })),
    }),
    async execute(_id: string, params: any, _signal: any, _u: any, ctx: any) {
      const model = modelOf(ctx);
      if (!model) return bad("no model available for a sub-agent");
      const { readFileSync } = await import("node:fs");
      const { join } = await import("node:path");
      const { inside } = await import("../src/rundir.ts");

      // Read-only tools, and they cannot leave the run directory: a verifier that
      // can read the operator's home is a second place the secrets gate has to
      // hold.
      const tools: sub.SubTool[] = [
        {
          name: "read_evidence",
          description: "Read a file from the run directory.",
          parameters: {
            type: "object",
            properties: { path: { type: "string" }, max_bytes: { type: "number" } },
            required: ["path"],
          },
          run: async (a) => {
            const p = String(a.path ?? "");
            if (!inside(host.rundir(), p)) {
              return `Refused: ${p} is outside the run directory. The evidence for ` +
                `this engagement is inside it.`;
            }
            try {
              const abs = p.startsWith("/") ? p : join(host.rundir(), p);
              return readFileSync(abs, "utf8").slice(0, Number(a.max_bytes ?? 40_000));
            } catch (e) {
              return `could not read ${p}: ${(e as Error).message}`;
            }
          },
        },
        {
          name: "lookup_binary",
          description: "What a binary can be made to do, from the offline fact table.",
          parameters: {
            type: "object",
            properties: { name: { type: "string" } },
            required: ["name"],
          },
          run: async (a) => {
            const caps = await kb.capabilities(String(a.name ?? ""));
            if (caps === null) return "the knowledge base is unreachable — unchecked";
            return caps.length === 0
              ? "nothing known about that binary"
              : caps.map((c) => `${c.source} ${c.binary}: ${c.function}`).join("\n");
          },
        },
      ];

      const artifact = params.path
        ? `The evidence is in ${params.path}; read it.`
        : `The evidence:\n\n${String(params.artifact ?? "(none given)").slice(0, 40_000)}`;

      const r = await sub.run({
        model, registry: ctx.modelRegistry,
        systemPrompt: sub.VERIFIER,
        task: `CLAIM: ${params.claim}\n\n${artifact}`,
        tools,
        maxTurns: 4,
        onUsage: (u) => pi.appendUsage?.({ ...u, note: "verifier" } as any),
      });
      const v = sub.parseVerification(r.text);
      pi.appendEntry("redcat_subagent", {
        agent: "verifier", claim: params.claim, verdict: v.verdict,
        because: v.because, missing: v.missing, turns: r.turns, stopped: r.stopped,
      });
      const body = [
        `${v.verdict}: ${v.because}`,
        v.missing !== "NONE" ? `\nMissing: ${v.missing}` : "",
      ].filter(Boolean).join("\n");
      // Fails CLOSED: anything but CONFIRMED comes back as an error, so the
      // claim is not quietly recorded as if it had been checked.
      return v.verdict === "CONFIRMED" ? text(body) : bad(body);
    },
  });

  // ── the background shell ─────────────────────────────────────────────────
  pi.registerTool({
    name: "bg_start",
    label: "Start in the background",
    description:
      "Run a command in the background, with its output in the run directory. " +
      "For the two things that cannot be synchronous: a HANDLER must be listening " +
      "before the payload fires, and a long scan is wall clock nobody has to wait " +
      "for. Governed by the same gate as `bash` — scope, destruction and exfil " +
      "are all checked before it starts.\n" +
      "Bind a listener to the interface that reaches the target, not to every " +
      "interface. Kill what you start: a listener left bound on a client's network " +
      "outlives the engagement.",
    parameters: Type.Object({
      command: Type.String({ description: "the command, as `sh -c` would run it" }),
      label: Type.Optional(Type.String({ description: "a word for the log file name" })),
      pty: Type.Optional(Type.String({
        description: "run it in a tmux session with this id, for a tool that needs a terminal",
      })),
    }),
    async execute(_id: string, params: any) {
      // Mechanical and ANNOUNCED: penelope's HOME, and a PTY where one is asked
      // for. A silent rewrite makes the next failure impossible to debug.
      const fix = bg.prepare(host.rundir(), String(params.command), String(params.pty ?? ""));
      const job = bg.start(host.rundir(), fix.command, String(params.label ?? ""));
      pi.appendEntry("redcat_job", { ...job, event: "start", rewrite: fix.note || undefined });
      return text([
        `${job.id} started (pid ${job.pid}); output in ${job.log}. ` +
        `Poll it with bg_poll, stop it with bg_kill.`,
        fix.note,
      ].filter(Boolean).join("\n\n"));
    },
  });

  pi.registerTool({
    name: "bg_poll",
    label: "Poll a background job",
    description:
      "Is it still running, and what has it written? Bookkeeping, so it is exempt " +
      "from every brake — a brake that fires on its own bookkeeping is a deadlock. " +
      "With no id, lists every job. Never blocked.",
    parameters: Type.Object({
      id: Type.Optional(Type.String({ description: "job id from bg_start" })),
      tail_bytes: Type.Optional(Type.Number({ description: "default 8000" })),
    }),
    async execute(_id: string, params: any) {
      if (!params.id) {
        const all = bg.all();
        if (all.length === 0) return text("No background jobs.");
        return text(all.map((j) =>
          `${j.id}  pid ${j.pid}  ${j.exitCode === null && j.signal === null
            ? "RUNNING" : `ended (${j.exitCode ?? j.signal})`}  ${j.log}\n    ${j.command}`,
        ).join("\n"));
      }
      const p = bg.poll(host.rundir(), String(params.id), params.tail_bytes);
      if (!p) return bad(`no such job: ${params.id}`);
      return text([
        `${p.job.id} ${p.running ? "RUNNING" : `ended (${p.job.exitCode ?? p.job.signal})`}` +
          `  ${p.bytes} bytes in ${p.job.log}`,
        "",
        p.tail,
      ].join("\n"));
    },
  });

  pi.registerTool({
    name: "bg_kill",
    label: "Kill a background job",
    description:
      "Stop a background job and its process GROUP — a scanner that forked and a " +
      "handler that re-exec'd both outlive killing the shell alone. Bookkeeping, " +
      "so no brake blocks it. Never blocked.",
    parameters: Type.Object({
      id: Type.String({ description: "job id" }),
      signal: Type.Optional(Type.String({ description: "SIGTERM (default) or SIGKILL" })),
    }),
    async execute(_id: string, params: any) {
      const out = bg.kill(String(params.id), (params.signal ?? "SIGTERM") as any);
      pi.appendEntry("redcat_job", { id: params.id, event: "kill", detail: out });
      return text(out);
    },
  });

  // A run must not end with a listener bound on a client's network, and the only
  // way to be sure is to look.
  pi.on("session_end", async (_e, ctx) => {
    const live = bg.running();
    if (live.length === 0) return undefined;
    ctx.ui?.notify?.(
      `redcat: ${live.length} background job(s) still running: ` +
      `${live.map((j) => `${j.id} (pid ${j.pid})`).join(", ")}. ` +
      `A listener left bound on a client's network outlives the engagement.`,
      "warn",
    );
    return undefined;
  });
}
