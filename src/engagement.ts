/** Is this engagement record coherent, and what happens if it is not?
 *
 * `config.authState` answers five questions -- is there a record, does the window
 * parse, has it opened, has it closed -- and those are the ones that BLOCK. This
 * file answers the rest, which is the larger set and until now was answered by
 * running and finding out.
 *
 * The distinction that organises it: a field can be wrong in two ways, and they
 * need different words.
 *
 *   BLOCKS   the run will not start, or will block every target action. The gate
 *            already enforces these; naming them before the run saves a cycle.
 *
 *   WRONG    the run starts, behaves, and is WRONG -- quietly. A coverage
 *            objective naming `wbe` is never met and nothing says why; a scope
 *            entry that is not a parseable host matches nothing and silently
 *            narrows the engagement. These are the ones worth a checker, because
 *            the gate cannot catch a mistake that looks like a decision.
 *
 * What is deliberately NOT here: filling any of it in. `client`, `authorized_by`,
 * `window` and `scope.allow` are the artifact that makes a run authorised, and
 * a harness that writes them has authorised itself. Checking is a different act
 * from deciding.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { authState, windowRemaining, type Engagement } from "./config.ts";
import { NEVER } from "./egress.ts";
import { parseIPv4, inNetwork } from "./ip.ts";
import { KINDS, isKind } from "./objective.ts";
import { PROVIDERS } from "./cloud.ts";

export type Severity = "blocks" | "wrong" | "note";

export interface Problem {
  severity: Severity;
  /** the field, in TOML path form, so it can be found without reading prose */
  field: string;
  /** what is wrong */
  says: string;
  /** what HAPPENS because of it, which is the part worth reading */
  so: string;
}

const HOSTNAME = /^\*?\.?[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

/** host | CIDR | *.domain | localhost. Anything else matches nothing, which is a
 * silently narrower engagement rather than an error. */
function scopeEntryProblem(entry: string): string {
  const e = entry.trim();
  if (!e) return "is empty";
  if (e.includes("/")) {
    const [net, bits] = e.split("/");
    if (parseIPv4(net) === null) return `"${net}" is not an IPv4 address`;
    const n = Number(bits);
    if (!Number.isInteger(n) || n < 0 || n > 32) return `"/${bits}" is not a prefix length`;
    return "";
  }
  if (parseIPv4(e) !== null) return "";
  if (!HOSTNAME.test(e)) return "is neither an address, a CIDR, nor a hostname";
  if (!e.includes(".") && e !== "localhost") {
    return `has no dot, so it matches only the literal name "${e}"`;
  }
  return "";
}

function labels(root: string): Set<string> {
  try {
    const d: any = parseToml(readFileSync(join(root, "config/surfaces.toml"), "utf8"));
    return new Set<string>(d.labels ?? []);
  } catch {
    return new Set();
  }
}

/** Every problem in the record, worst first. An empty list means the record is
 * coherent -- which is not the same as correct, because nothing here can know
 * whether the client agreed to what it says. */
export function check(
  eng: Engagement | null,
  cfg: any,
  root: string,
  now: Date = new Date(),
): Problem[] {
  const out: Problem[] = [];
  const add = (severity: Severity, field: string, says: string, so: string) =>
    out.push({ severity, field, says, so });

  // ── authorization, which is the half that BLOCKS ─────────────────────────
  const state = authState(eng, now);
  if (state === "no-record") {
    for (const [f, what] of [
      ["client", "who the engagement is for"],
      ["authorized_by", "who agreed to it"],
      ["window.start", "when it opens"],
      ["window.end", "when it closes"],
    ] as const) {
      const v = f === "client" ? eng?.client
        : f === "authorized_by" ? eng?.authorized_by
          : f === "window.start" ? eng?.window?.start : eng?.window?.end;
      if (!v) {
        add("blocks", f, `missing: ${what}`,
          "every tool call is blocked. This is the case the gate exists for, and " +
          "it is the thing that makes this safe to hand to someone else.");
      }
    }
    if (!eng) {
      add("blocks", "(file)", "there is no engagement file at all",
        "cp engagement.example.toml engagement.toml and fill it in.");
    }
  }
  if (state === "unreadable") {
    add("blocks", "window", "start and end are not both parseable timestamps with end after start",
      "every tool call is blocked. A date nobody can parse is not a control.");
  }
  if (state === "not-yet") {
    add("blocks", "window.start", `the window opens at ${eng?.window?.start}`,
      "every tool call is blocked until then. The client agreed to a window as " +
      "well as a scope, and moving it is the operator's decision.");
  }
  if (state === "expired") {
    add("blocks", "window.end", `the window closed at ${eng?.window?.end}`,
      "every tool call is blocked. Everything else about the run still looks " +
      "correct, which is exactly why this is checked: past the window it is no " +
      "longer authorised testing.");
  }
  if (state === "ok") {
    const left = windowRemaining(eng, now);
    if (left !== null && left < 60) {
      add("note", "window.end", `${left} minutes left`,
        "past it every target action is blocked. The agent is warned " +
        `${cfg?.safety?.window_warn_min ?? 30} minutes out so it can write the ` +
        "report from what is already recorded.");
    }
  }

  // ── scope, where a mistake looks like a decision ─────────────────────────
  const allow = eng?.scope?.allow ?? [];
  const deny = eng?.scope?.deny ?? [];
  if (allow.length === 0) {
    add("blocks", "scope.allow", "is empty",
      "nothing is in scope, so every command naming a host is blocked as " +
      "OUT OF SCOPE. A run with no allow list cannot touch anything.");
  }
  for (const [i, e] of allow.entries()) {
    const p = scopeEntryProblem(String(e));
    if (p) {
      add("wrong", `scope.allow[${i}]`, `"${e}" ${p}`,
        "it matches nothing, so the engagement is SILENTLY NARROWER than it " +
        "reads. Nothing errors; the host is simply never allowed.");
    }
  }
  for (const [i, e] of deny.entries()) {
    const p = scopeEntryProblem(String(e));
    if (p) {
      add("wrong", `scope.deny[${i}]`, `"${e}" ${p}`,
        "it matches nothing, so a host you meant to EXCLUDE is not excluded. " +
        "This is the dangerous direction of the same mistake.");
    }
  }
  // An allow entry wholly inside a deny range. Deny wins, so the allow is dead
  // text -- and reading an allow list that cannot allow is how an operator
  // believes a host is in scope.
  for (const a of allow) {
    for (const d of deny) {
      const as = String(a).split("/")[0];
      if (!String(d).includes("/") || parseIPv4(as) === null) continue;
      if (inNetwork(String(d), as)) {
        add("wrong", "scope", `allow "${a}" is inside deny "${d}"`,
          "deny wins, so that allow entry can never match. It reads as in scope " +
          "and is not.");
      }
    }
  }
  // A scope that names something on the egress never-list.
  for (const a of allow) {
    const as = String(a).split("/")[0];
    if (parseIPv4(as) === null) continue;
    const hit = NEVER.find((n) => inNetwork(n.range, as));
    if (hit) {
      add("note", "scope.allow", `"${a}" is in ${hit.range}`,
        `${hit.why}. The host scope allows it and the recording proxy will ` +
        "still refuse it: the never-list applies whatever the allow list says. " +
        "On a lab against loopback that is expected; on a client it is a mistake.");
    }
  }

  // ── the objective, which decides when the run STOPS ──────────────────────
  const o = (eng as any)?.objective;
  if (!o) {
    add("note", "objective", "no [objective] block",
      "nothing can say whether the engagement is done, so `--loop` refuses and " +
      "the ceiling is the only stop. A loop with no objective runs to the " +
      "ceiling and calls that a result.");
  } else {
    const kind = String(o.kind ?? "");
    if (!isKind(kind)) {
      add("blocks", "objective.kind", `"${kind}" is not one of ${KINDS.join(" | ")}`,
        "the objective is DISCARDED entirely -- `fromEngagement` returns null -- " +
        "so `--loop` refuses and nothing judges done.");
    } else {
      const known = labels(root);
      if (kind === "coverage") {
        const surfaces: string[] = o.surfaces ?? [];
        if (surfaces.length === 0) {
          add("wrong", "objective.surfaces", "a coverage objective names no surfaces",
            "it can never be met, and the tier-2 bar -- a defensible negative -- " +
            "cannot be produced.");
        }
        for (const s of surfaces) {
          if (!known.has(String(s))) {
            add("wrong", "objective.surfaces", `"${s}" is not a surface label`,
              "no result will ever carry it, so the objective is never met and " +
              "nothing says why. The labels are the closed whitelist in " +
              "config/surfaces.toml.");
          }
        }
      }
      if (kind === "access") {
        const req: string[] = o.require_access ?? [];
        if (req.length === 0) {
          add("wrong", "objective.require_access", "an access objective requires nothing",
            "it is never met: `evaluate` returns false for an access objective " +
            "with an empty requirement, on purpose.");
        }
        for (const r of req) {
          if (!/^[^@\s]+@[^@\s]+$/.test(String(r))) {
            add("wrong", "objective.require_access", `"${r}" is not <principal>@<asset>`,
              "it cannot match a proven access claim, which is built from that " +
              "exact shape, so the objective is never met.");
          }
        }
      }
      if (kind === "flags" && !o.count && !(o.require ?? []).length) {
        add("note", "objective.count", "a flags objective names neither a count nor names",
          "it defaults to one flag with an evidence id.");
      }
      if (kind === "report" && !o.min_findings) {
        add("note", "objective.min_findings", "not set",
          "it defaults to one evidence-backed finding.");
      }
    }
  }

  // ── cloud, where a wrong account looks like a right one ──────────────────
  const cloud = (eng as any)?.scope?.cloud;
  for (const key of ["allow", "deny"] as const) {
    for (const [i, e] of (cloud?.[key] ?? []).entries()) {
      const where = `scope.cloud.${key}[${i}]`;
      const prov = String((e as any).provider ?? "");
      if (!(PROVIDERS as readonly string[]).includes(prov)) {
        add("wrong", `${where}.provider`,
          `"${prov}" is not one of ${PROVIDERS.join(" | ")}`,
          "the entry never matches, so the tenancy it names is not actually " +
          "scoped -- and a command against the wrong account looks identical to " +
          "one against the right account.");
      }
      const acct = String((e as any).account ?? "");
      if (prov === "aws" && acct && !/^\d{12}$/.test(acct)) {
        add("wrong", `${where}.account`, `"${acct}" is not a 12-digit AWS account id`,
          "it will never match an account read out of an ARN, so this entry " +
          "scopes nothing.");
      }
      if (!acct && !(e as any).prefix) {
        add("wrong", where, "names neither an account nor a prefix",
          "it matches every tenancy of that provider, which is not a scope.");
      }
    }
  }

  // ── egress, where being wrong cannot be undone after the packet ──────────
  const eg = cfg?.egress ?? {};
  const route = String(eg.route ?? "direct");
  if (!["direct", "proxy", "redirector", "jump"].includes(route)) {
    add("wrong", "egress.route (config)", `"${route}" is not a known route`,
      "it is treated as not-direct, so every command is checked against a way " +
      "out that is not described.");
  }
  if (route !== "direct" && !String(eg.via ?? "")) {
    add("wrong", "egress.via (config)", `route is "${route}" and via is empty`,
      "a command can only honour a way out that has an address. With the " +
      "recording proxy running its own URL is used; without it, nothing is.");
  }
  if (route === "direct") {
    add("note", "egress.route (config)", "direct",
      "your source address is in the target's logs, and the report says so. " +
      "That is the honest posture, not a gap -- but it is a posture, so state it " +
      "to whoever authorised this.");
  }

  // ── the clock the window is enforced against ─────────────────────────────
  if (state === "ok") {
    const sync = String(cfg?.__clock?.synchronised ?? "");
    if (sync && !/yes|normal/i.test(sync)) {
      add("note", "(host clock)", `synchronisation reads "${sync}"`,
        "the window is enforced against THIS host's clock, and a wrong clock " +
        "either blocks legitimate work or authorises work outside the window -- " +
        "neither of which is visible from inside the run.");
    }
  }

  const rank: Record<Severity, number> = { blocks: 0, wrong: 1, note: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}

export function blocking(problems: Problem[]): boolean {
  return problems.some((p) => p.severity === "blocks");
}

/** For a terminal. Grouped by what happens, because that is what an operator
 * needs to decide what to fix first. */
export function render(problems: Problem[], path: string): string {
  const out = [`engagement: ${path}`, ""];
  if (problems.length === 0) {
    return [
      ...out,
      "COHERENT. Every field parses, the window is open, the scope matches",
      "something, and the objective can be met.",
      "",
      "That is not the same as CORRECT: nothing here can know whether the client",
      "agreed to what this file says. The record is the artifact that makes the",
      "run authorised, and only a person can put it there.",
    ].join("\n");
  }
  for (const sev of ["blocks", "wrong", "note"] as const) {
    const mine = problems.filter((p) => p.severity === sev);
    if (mine.length === 0) continue;
    out.push({
      blocks: "BLOCKS -- the run will not act until this is fixed",
      wrong: "WRONG -- the run starts, behaves, and is quietly wrong",
      note: "NOTE -- true, and worth knowing before you start",
    }[sev], "");
    for (const p of mine) {
      out.push(`  ${p.field}`, `      ${p.says}`, `      -> ${p.so}`, "");
    }
  }
  return out.join("\n");
}

// ── scaffolding, for a LAB and only for a lab ───────────────────────────────

export class ScaffoldRefused extends Error {}

export interface LabTarget {
  name: string;
  address: string;
}

/** A lab engagement record.
 *
 * THIS GENERATES AN AUTHORIZATION RECORD, which in any other context is forging
 * one. Three things keep it honest and the third is the only one that survives
 * being copied:
 *
 *   it refuses unless the LAB profile is selected;
 *   it refuses to overwrite a file that already exists;
 *   and `client` says what it is, in the field an operator reads first, so the
 *   file cannot be mistaken for a client record by anyone who opens it.
 *
 * A lab is different in the one way that matters: nobody else is harmed. The lab
 * rents you the box and there is no third party to agree on their behalf, which
 * is also why `config/profiles/lab.toml` sets `require_authorization = false`.
 * None of that is true of a client, and this cannot tell the difference -- the
 * `client` line is the whole defence.
 */
export const LAB_CLIENT = "LAB — not a client engagement";

export function scaffoldLab(
  targets: LabTarget[],
  opts: {
    profile?: string;
    exists?: boolean;
    days?: number;
    now?: Date;
    /** the provider id, which goes in `[provider.<id>]`. NAMED BY THE CALLER and
     * never hardcoded: this file is the generic layer, and the generic layer
     * knowing one lab by name is the platform leak the provider contract exists
     * to prevent. `test/checkers.test.ts` catches it, and caught this. */
    provider?: string;
    /** the interface that reaches the lab, for the provider block */
    iface?: string;
  } = {},
): string {
  if ((opts.profile ?? "") !== "lab") {
    throw new ScaffoldRefused(
      "Refused: generating an authorization record is only defensible for a LAB, " +
      "where nobody else is harmed. Re-run with REDCAT_PROFILE=lab.\n" +
      "For a client the record comes from the client: who agreed, for whom, and " +
      "until when. A harness that writes it has authorised itself.",
    );
  }
  if (opts.exists) {
    throw new ScaffoldRefused(
      "Refused: engagement.toml already exists. Overwriting an authorization " +
      "record is the one edit nothing here will make for you -- move it aside " +
      "yourself if that is what you want.",
    );
  }
  if (targets.length === 0) {
    throw new ScaffoldRefused("Refused: name at least one target (a name and an address).");
  }
  const provider = String(opts.provider ?? "").trim();
  if (!/^[a-z0-9-]+$/.test(provider)) {
    throw new ScaffoldRefused(
      "Refused: name the provider, lowercase. It goes in [provider.<id>], and " +
      "this file does not know which lab you are on -- a generic layer that knows " +
      "one provider by name is the leak the contract exists to prevent.",
    );
  }
  for (const t of targets) {
    const p = scopeEntryProblem(t.address);
    if (p) throw new ScaffoldRefused(`Refused: target "${t.name}" address "${t.address}" ${p}.`);
  }
  const now = opts.now ?? new Date();
  const end = new Date(now.getTime() + Number(opts.days ?? 7) * 86_400_000);
  const iso = (d: Date) => d.toISOString().replace(/\.\d+Z$/, "Z");

  return `# GENERATED by \`bin/redcat --new-lab\`. A LAB record, and it says so in the
# \`client\` field because that is the field anyone who opens this reads first.
#
# THIS IS NOT A CLIENT ENGAGEMENT RECORD AND MUST NOT BE USED AS ONE. For a
# client the record comes from the client -- who agreed, for whom, and until when
# -- and a harness that writes it has authorised itself. A lab is different in the
# one way that matters: the lab rents you the box and there is no third party to
# agree on their behalf.
client = "${LAB_CLIENT}"
authorized_by = "the operator, on a rented lab box"

[window]
# ${opts.days ?? 7} days from generation. Past the end every target action is
# blocked, which is the same rule a client engagement runs under.
start = "${iso(now)}"
end = "${iso(end)}"

[target]
name = "${targets[0].name}"

[scope]
# Exactly the addresses named below and nothing else. A pivot range derived from
# the route table is allowed by containment, and the control for that is
# DISCLOSURE in the report rather than refusal.
allow = [${targets.map((t) => `"${t.address}"`).join(", ")}]
deny = []

[objective]
# A lab's usual objective. Change it: it decides when the run STOPS, and with no
# objective \`--loop\` refuses rather than running to the ceiling and calling that
# a result.
kind = "flags"
count = 2
require = ["user", "root"]

[provider.${provider}]
# Targets come from THIS RECORD, never from a dashboard: a provider that can read
# the dashboard can also read targets nobody authorised.
interface = "${opts.iface ?? "tun0"}"
${targets.map((t) => `
[[provider.${provider}.targets]]
id = "${t.name}"
name = "${t.name}"
address = "${t.address}"`).join("")}
`;
}
