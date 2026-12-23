/** The board, the gap and the inventory, as TOOLS.
 *
 * redcat5 made the model run `redcat hypothesis --refute H1 --because "..."`, so
 * the board moved only when the model remembered the syntax -- and the scope gate
 * had to be taught that the reason text was prose, because an IP inside a
 * rationale read as a destination. A registered tool has typed arguments and
 * cannot be mistyped, reaches nothing, and is exempt from every brake by name
 * (verdicts.HARNESS_TOOLS) rather than by a regex over a command line.
 *
 * Every transition is appended to the session tree AND to journal.md, because a
 * transition nobody can see is a transition in a file nobody opens -- and the
 * journal write is what clears the memory brake, so recording the board is also
 * how the agent stays unblocked.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as assetmod from "../src/asset.ts";
import * as board from "../src/board.ts";
import * as coverage from "../src/coverage.ts";
import * as inv from "../src/inventory.ts";
import * as mapmod from "../src/map.ts";
import * as vantage from "../src/vantage.ts";
import * as state from "../src/state.ts";

/** What the harness holds for this session. Set by ext/redcat.ts, which owns the
 * state object: two writers to one state file is the lock this project removed. */
export interface Host {
  rundir(): string;
  cfg(): any;
  engagement(): any;
  /** the host scope, which the egress policy is built from */
  scope(): { allow: string[]; deny: string[] };
  channelHome(): string;
  state(): state.State;
  map(): mapmod.Map;
  save(): void;
  saveMap(): void;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
const bad = (t: string) => ({ ...text(t), isError: true });

/** The projections, rewritten after every transition. Generated, and marked so. */
function project(host: Host): void {
  const dir = host.rundir();
  writeFileSync(join(dir, "hypotheses.md"), board.render(host.state()));
  inv.write(dir, host.state());
  mapmod.write(dir, host.map());
  writeFileSync(join(dir, "recon/coverage.md"), coverage.render(host.state(), host.map()));
}

/** The journal is the run's memory across a relaunch, so a transition goes in it.
 * Appended, never rewritten: 60 restarts of a run that remembers nothing is 60
 * first attempts. */
function journal(host: Host, line: string): void {
  const st = host.state();
  appendFileSync(
    join(host.rundir(), "journal.md"),
    `\n- [${new Date().toISOString()}] (exp ${st.experiments}) ${line}\n`,
  );
  st.journal_stall = 0;
}

export default function (pi: ExtensionAPI, host: Host) {
  const done = (line: string) => {
    journal(host, line);
    project(host);
    host.save();
    pi.appendEntry("redcat_board", { line, state: host.state().hypotheses });
    return text(line);
  };

  pi.registerTool({
    name: "hypothesis",
    label: "Board",
    description:
      "Move the hypothesis board. This is the ONLY thing that moves it: " +
      "hypotheses.md is a projection and editing it changes nothing. No brake " +
      "ever blocks this call, and several brakes are cleared by it — the " +
      "per-hypothesis budget is keyed on the focused hypothesis, so moving the " +
      "focus restarts that count.\n" +
      "open: needs the claim AND the single test whose result would KILL it. " +
      "confirm/refute: need the evidence you OBSERVED. A refutation is refused " +
      "when the harness has seen every attempt on that hypothesis come back " +
      "inconclusive, because an attempt that never reached the mechanism taught " +
      "you nothing about it — park that instead and name what you are missing.",
    parameters: Type.Object({
      move: Type.Union(board.MOVES.map((m) => Type.Literal(m)), {
        description: "open | focus | confirm | refute | park | supersede",
      }),
      id: Type.Optional(Type.String({ description: "hypothesis id; assigned on open" })),
      claim: Type.Optional(Type.String({ description: "open: what you claim is true" })),
      test: Type.Optional(Type.String({
        description: "open: the single test whose result would kill this claim",
      })),
      because: Type.Optional(Type.String({ description: "open: the observation behind it" })),
      gain: Type.Optional(Type.String({ description: "open: the privilege it would gain" })),
      evidence: Type.Optional(Type.String({
        description: "confirm/refute: what you observed, not what should have happened",
      })),
      missing: Type.Optional(Type.String({
        description: "park: the capability you lack — a credential, a route, a tool, a foothold",
      })),
      by: Type.Optional(Type.String({ description: "supersede: the hypothesis that replaces it" })),
    }),
    async execute(_id: string, params: any) {
      const r = board.apply(host.state(), params as board.Transition);
      return r.ok ? done(r.line) : bad(r.line);
    },
  });

  pi.registerTool({
    name: "gap",
    label: "Gap",
    description:
      "Record the privilege gap: where you stand now, the objective, and every hop " +
      "you can name between them. Everything else exists to shrink this; an action " +
      "that does not shrink it is collecting trivia. Call it with `moved` to record " +
      "a hop you actually made — that is refused unless the harness has seen a " +
      "conclusive success since the last one, because a command that exited 0 is " +
      "not a hop. Never blocked.",
    parameters: Type.Object({
      position: Type.Optional(Type.String({ description: "where you stand, in one line" })),
      objective: Type.Optional(Type.String({ description: "the objective — not always root" })),
      hops: Type.Optional(Type.Array(Type.String(), {
        description: "the hops between, in order",
      })),
      moved: Type.Optional(Type.String({
        description: "a hop you have VERIFIED: what moved, and what proved it",
      })),
    }),
    async execute(_id: string, params: any) {
      const st = host.state();
      const r = params.moved
        ? board.movement(st, String(params.moved))
        : board.setGap(st, params);
      return r.ok ? done(r.line) : bad(r.line);
    },
  });

  pi.registerTool({
    name: "inventory",
    label: "Inventory",
    description:
      "Record what an asset can DO and what you have NOT looked at yet, or what a " +
      "piece of information you already hold PROVES. One row per capability, with " +
      "the tool call that observed it: no evidence, not in the inventory.\n" +
      "`function` is what it can do, never what it is — \"SMB on 445\" is a service, " +
      "\"a writable share anonymous can list\" is a function. `unexplored` is the " +
      "column that matters: an inventory listing only what was found cannot say " +
      "whether enumeration is finished, and it is what opens the gate on an attack " +
      "before enumeration has saturated. Never blocked.",
    parameters: Type.Object({
      asset: Type.String({
        description: `the host, service or endpoint — or "${inv.HELD}" for information in hand`,
      }),
      function: Type.String({
        description: "what it can DO, or what the held information PROVES",
      }),
      evidence: Type.String({ description: "the tool call id that observed it" }),
      implies: Type.Optional(Type.String({
        description: "what it would unlock: new access > new credential > new surface > new fact",
      })),
      unexplored: Type.Optional(Type.String({
        description: "what about this asset has NOT been looked at yet",
      })),
    }),
    async execute(_id: string, params: any) {
      const st = host.state();
      if (!String(params.evidence ?? "").trim()) {
        return bad("No evidence id, not in the inventory — the rule findings already live under.");
      }
      const row: inv.Row = {
        asset: String(params.asset).trim(),
        function: String(params.function).trim(),
        evidence: String(params.evidence).trim(),
        implies: params.implies ? String(params.implies).trim() : undefined,
        unexplored: params.unexplored ? String(params.unexplored).trim() : undefined,
        kind: "recorded",
        at: st.experiments,
      };
      inv.record(host.rundir(), row);
      inv.mirror(st, row);
      return done(
        `inventory ${row.asset}: ${row.function}` +
          (row.unexplored ? ` | unexplored: ${row.unexplored}` : ""),
      );
    },
  });
  pi.registerTool({
    name: "map",
    label: "Map",
    description:
      "The asset map: who is out there, how we reach them, and who trusts whom. " +
      "An asset is NOT an address — the far side of a tunnel renumbers the same " +
      "machine, and under address-keying that is two assets, two coverage rows, " +
      "two budgets, and a board that can open the same hypothesis twice without " +
      "noticing.\n" +
      "identify: record an identifier. A STRONG one (" +
      assetmod.STRONG.join(", ") +
      ") merges two addresses into one asset, or SPLITS an asset when it changed " +
      "for the same address — DHCP reuse and a rebuilt host, where nothing errors " +
      "and the old facts are simply wrong. A corroborating one (" +
      assetmod.CORROBORATING.join(", ") +
      ") raises confidence and never merges alone.\n" +
      "reach: an asset answered on these ports, FROM the current vantage, over " +
      "this route. A reachability fact without a vantage is not a fact.\n" +
      "trust: a credential authenticates here as this principal, this asset " +
      "trusts that domain, we hold a session there — and the most valuable edge " +
      "on the graph, A can reach B even though WE cannot, which is the reason to " +
      "enumerate from every foothold.\n" +
      "path: the cheapest route from where we stand to the objective, by " +
      "cost/gain over those edges. Never blocked.",
    parameters: Type.Object({
      move: Type.Union(
        ["identify", "reach", "trust", "path", "ours", "derived"].map((m) => Type.Literal(m)),
        { description: "identify | reach | trust | path | ours | derived" },
      ),
      asset: Type.Optional(Type.String({ description: "asset id, or an address to create one" })),
      kind: Type.Optional(Type.String({
        description: "identify: the identifier kind. trust: authenticates | trusts | admin | session | canreach",
      })),
      value: Type.Optional(Type.String({ description: "identify: the identifier itself" })),
      to: Type.Optional(Type.String({
        description: "trust/path: the other end. ours: a target address, and the kernel is asked",
      })),
      as: Type.Optional(Type.String({ description: "trust: the principal, credential or user" })),
      gain: Type.Optional(Type.String({ description: "trust: access | credential | surface | fact" })),
      cost: Type.Optional(Type.Number({ description: "trust: relative cost of using it, default 1" })),
      ports: Type.Optional(Type.Array(Type.Number(), { description: "reach: ports that answered" })),
      route: Type.Optional(Type.String({ description: "reach: interface, tunnel or proxy chain" })),
      address: Type.Optional(Type.String({ description: "ours: our address at this vantage" })),
      dev: Type.Optional(Type.String({ description: "ours: the interface that reaches it" })),
      evidence: Type.Optional(Type.String({ description: "the tool call id that saw it" })),
    }),
    async execute(_id: string, params: any) {
      const m = host.map();
      const st = host.state();
      const at = st.experiments;
      const need = (k: string) => bad(`map ${params.move} needs ${k}.`);

      switch (params.move) {
        case "ours": {
          // Three things depend on our own address and all three are in the code
          // already: the scope exemption for it, the listener-binding warning
          // that names the interface, and the callback address a payload is
          // given. Re-run per pivot, never cached per run.
          //
          // With a target and no address, the kernel is asked: `ip route get` is
          // authoritative when more than one tunnel is up, where guessing from
          // `ip a` takes whichever interface was listed first.
          let address = params.address ? String(params.address) : "";
          let dev = params.dev ? String(params.dev) : "";
          if (!address && params.to) {
            const v = vantage.resolve(String(params.to));
            if (!v) {
              return bad(
                `Could not resolve the route to ${params.to}. Give address and dev, ` +
                `or name an address rather than a hostname.`,
              );
            }
            address = v.address;
            dev = v.dev;
          }
          if (!address) return need("address, or `to` for the kernel to be asked");
          m.ours[m.vantage] = { address, dev, at };
          host.saveMap();
          return done(`we are ${address} on ${dev || "?"} from ${m.vantage}`);
        }
        case "derived": {
          // Pivoting is ordinary work and the control is DISCLOSURE, not refusal:
          // the far side of each hop is created at run time, so the engagement's
          // allow list could not name it. What the client is owed is the list of
          // ranges entered by derivation, and why -- and the report prints it.
          if (!params.value) return need("value (the range, e.g. 172.16.3.0/24)");
          const list = (st.derived_scope ??= []);
          const range = String(params.value);
          if (!list.some((d) => d.range === range)) {
            list.push({
              range,
              from: String(params.asset ?? m.vantage),
              why: String(params.as ?? "derived from the route table at this vantage"),
            });
            host.save();
          }
          return done(`derived scope: ${range} from ${params.asset ?? m.vantage}`);
        }
        case "identify": {
          if (!params.asset || !params.kind || !params.value) return need("asset, kind and value");
          if (!params.evidence) return bad("No evidence id, not a fact.");
          const id = m.assets[params.asset] ? String(params.asset) : mapmod.seen(m, String(params.asset), at);
          const names = m.assets[id]?.names ?? [];
          for (const n of names) {
            const why = assetmod.disqualified(m.assets, n, String(params.kind), String(params.value));
            if (why) return bad(why);
          }
          const r = mapmod.identify(
            m, id, String(params.kind), String(params.value), String(params.evidence), at,
          );
          host.saveMap();
          return done(
            r.note ||
            `${r.id}: ${params.kind} = ${String(params.value).slice(0, 32)}` +
              `${assetmod.isStrong(String(params.kind)) ? " (strong)" : " (corroborating; never merges alone)"}`,
          );
        }
        case "reach": {
          if (!params.asset) return need("asset");
          if (!params.evidence) return bad("No evidence id, not a fact.");
          const id = m.assets[params.asset] ? String(params.asset) : mapmod.seen(m, String(params.asset), at);
          mapmod.reach(m, {
            asset: id, ports: (params.ports ?? []) as number[],
            route: String(params.route ?? "?"), evidence: String(params.evidence), at,
          });
          host.saveMap();
          return done(
            `from ${m.vantage}: ${id} answered on ${(params.ports ?? []).join(",") || "?"} ` +
            `via ${params.route ?? "?"}`,
          );
        }
        case "trust": {
          if (!params.asset || !params.to || !params.kind) return need("asset, to and kind");
          if (!params.evidence) return bad("No evidence id, not a fact.");
          mapmod.trust(m, {
            kind: params.kind as any, from: String(params.asset), to: String(params.to),
            as: params.as ? String(params.as) : undefined,
            gain: (params.gain ?? "fact") as any,
            cost: Number(params.cost ?? 1), evidence: String(params.evidence), at,
          });
          host.saveMap();
          return done(
            `${params.asset} --${params.kind}${params.as ? `(${params.as})` : ""}--> ${params.to}`,
          );
        }
        case "path": {
          const from = String(params.asset ?? m.vantage);
          const to = String(params.to ?? "");
          if (!to) return need("to (the objective's asset)");
          const hops = mapmod.path(m, from, to);
          if (hops === null) {
            return text(
              `No known path from ${from} to ${to}.\n` +
              `That is the gap, stated: what is missing is an edge, and the edge ` +
              `most likely to exist and be unrecorded is "A can reach B even though ` +
              `we cannot" — which is found by enumerating FROM a foothold, not from here.`,
            );
          }
          return text([
            `${from} -> ${to}: ${hops.length} hop${hops.length === 1 ? "" : "s"}`,
            ...hops.map((h, i) =>
              `  ${i + 1}. ${h.via}${h.as ? `(${h.as})` : ""} -> ${h.to}` +
              `  gain ${h.gain}, cost ${h.cost}`),
          ].join("\n"));
        }
      }
      return bad(`unknown move: ${params.move}`);
    },
  });
}
