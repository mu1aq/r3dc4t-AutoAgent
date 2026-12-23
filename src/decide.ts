/** The ONE brake. Every signal writes state; exactly one function enforces.
 *
 * redcat4 had nine independent enforcement points (hook repeat-block, burst
 * guard, spoiler block, auditor push, guard_pre, sameness arbiter, oversee gate,
 * surrender gate, debate gate), three of which were overlapping anti-repeat
 * mechanisms, each with its own dotfile. Signals are kept; enforcement is here.
 *
 * SAFETY NOTE: the solver runs without interactive confirmation, so this function
 * is the only thing standing between the model and the network. Order matters:
 * operator halt, then authorization, then self-protection, then destructive, then
 * scope, then the anti-grind layers. Fail CLOSED on the safety checks and fail
 * OPEN on the accounting ones -- a bug in grind detection must not stop a
 * legitimate hunt, but a bug in scope handling must not let a packet out.
 */
import { existsSync } from "node:fs";
import { basename as pathBasename, join, resolve } from "node:path";
import * as describing from "./describing.ts";
import { parseIPv4, Scope } from "./scope.ts";
import * as cloud from "./cloud.ts";
import { inside, otherRuns, writeTargets } from "./rundir.ts";
import type { State } from "./state.ts";
import { pace, type Decision } from "./pacing.ts";
import {
  ALLOW, BLOCK, DEBATE_SAFE, HARNESS_TOOLS, WARN, isResearch, msg, reachesNetwork,
} from "./verdicts.ts";

// ── destructive on the ATTACK HOST. Never relaxed by a profile. ─────────────
//
// THE ATTACK HOST IS ASSUMED TO BE LINUX. Written down in `dialect.ATTACK_HOST`
// and repeated here because this is where it bites: these patterns are correct
// for Linux and for nothing else, and the path comparisons below (the control-file
// check and the run-directory containment) compare POSIX prefixes, which is
// decorative against a backslash path, a drive letter, a UNC root or an 8.3 short
// name. If this harness is ever run from Windows those three things break, and
// they break SILENTLY.
// Two patterns, deliberately: dangerous VERBS must appear in command position
// (line start, after a separator, or after sudo/doas/xargs) so that
// `grep -r "shutdown" .` is not blocked, while unambiguous DEVICE WRITES are
// matched anywhere because there is no benign reading of them.
const CMD_POS =
  String.raw`(?:^|[\n;&|]\s*|\$\(|` + "`" +
  String.raw`|\bsudo(?:\s+-[a-zA-Z]+)*\s+|\bdoas\s+|\bxargs\s+(?:-\S+\s+)*)`;

const HOST_DESTRUCTIVE_CMD = new RegExp(
  CMD_POS + "(?:" + [
    String.raw`rm\s+(?:-[a-zA-Z]*\s+)*-[a-zA-Z]*[rf][a-zA-Z]*\s+/(?:\s|$|\*|\.\s)`,
    String.raw`mkfs(?:\.\w+)?\s+[^|;]*(?:/dev/|\b[a-z]:)`,
    String.raw`shred\s+[^|;]*/dev/`,
    String.raw`chmod\s+-R\s+0{3}\s+/`,
    String.raw`chown\s+-R\s+\S+\s+/(?:\s|$)`,
    String.raw`(?:shutdown|reboot|halt|poweroff|init\s+0)(?:\s|$)`,
    String.raw`iptables\s+(?:-F|--flush)`,
    String.raw`userdel\s+-r\s+root`,
    String.raw`history\s+-c`,
    String.raw`truncate\s+-s\s*0\s+/var/log`,
  ].join("|") + ")",
  "i",
);

const HOST_DESTRUCTIVE_ANY = new RegExp("(?:" + [
  String.raw`dd\s+[^|;]*of=/dev/(?:sd|nvme|vd|hd)`,
  String.raw`>\s*/dev/(?:sd|nvme|vd|hd)[a-z0-9]*\s*$`,
  String.raw`:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;\s*:`,
  String.raw`rm\s+-rf\s+--no-preserve-root`,
].join("|") + ")", "i");

export function hostDestructive(cmd: string): boolean {
  return HOST_DESTRUCTIVE_CMD.test(cmd) || HOST_DESTRUCTIVE_ANY.test(cmd);
}

// Destruction in a CLOUD tenancy, matched by VERB POSITION rather than by
// product.
//
// The first version of this rule enumerated twenty-five commands -- `aws s3 rm
// --recursive`, `az group delete`, `gcloud projects delete` -- and that is the
// same unwinnable shape as the allow list of tool names this file already
// inverted once. It blocked `aws s3 rm --recursive` and not `aws s3api
// delete-object`, and it knew nothing about a service that ships next quarter.
//
// Cloud CLIs are regular: `<cli> <service> <verb>-<noun>`. The verbs are a closed
// set and the nouns do not matter, so the rule matches the OPERATION token. A
// service nobody here has heard of is covered by construction.
//
// Two verb classes, because they are not the same question:
//
//   IRREVERSIBLE -- delete, destroy, purge, terminate, erase. There is no
//   snapshot of someone's account, so this is blocked and no profile relaxes it.
//
//   DISRUPTIVE -- stop, disable, detach, revoke, drain, suspend. The service goes
//   down and comes back. Blocked by the same switch as host destruction, which an
//   engagement objective may relax.
const CLOUD_CLI =
  /(^|[\n;&|]\s*|\bsudo\s+)(aws|az|gcloud|gsutil|kubectl|oc|helm|eksctl|doctl|aliyun|ibmcloud|rclone|s3cmd|terraform|tofu|pulumi|cdk|az\.cmd)\b/i;

// The operation token: `delete-trail`, `terminate-instances`,
// `schedule-key-deletion`. Anchored to a token so a filter value such as
// `Values=terminated` is not an operation.
const CLOUD_IRREVERSIBLE =
  /(^|\s)(delete|destroy|purge|terminate|erase|wipe|rb|deprovision|teardown)([-\s]|$)|(^|\s)\S*delet(e|ion)\S*(\s|$)|(^|\s)rm\s+[^|;]*(-r|--recursive|--force)/i;
const CLOUD_DISRUPTIVE =
  /(^|\s)(stop|disable|detach|revoke|suspend|drain|cordon|evict|scale)([-\s]|$)/i;

// ...and one place where the RESOURCE decides rather than the verb. Stopping a
// trail is reversible and is still never acceptable: on an authorised engagement
// it takes away the client's ability to verify what we did, which destroys the
// deliverable rather than the tenancy.
const AUDIT_RESOURCE =
  /(cloudtrail|guardduty|securityhub|\bconfig\b|log-group|logging|diagnostic-settings|activity-log|audit|monitor\s+diagnostic|sinks)/i;

export type CloudVerdict = "irreversible" | "disruptive" | "audit" | null;

/** Which class of cloud action this is, or null when it is a read. */
export function cloudDestructive(cmd: string): CloudVerdict {
  if (!CLOUD_CLI.test(cmd)) return null;
  const irreversible = CLOUD_IRREVERSIBLE.test(cmd);
  const disruptive = CLOUD_DISRUPTIVE.test(cmd);
  if ((irreversible || disruptive) && AUDIT_RESOURCE.test(cmd)) return "audit";
  if (irreversible) return "irreversible";
  if (disruptive) return "disruptive";
  return null;
}

// Destructive against the TARGET: blocked unless the objective allows it (lab boxes).
//
// It had Windows forms and no Darwin ones, which is the same one-platform hole
// the classify rules carried: `diskutil eraseDisk` destroys a volume, and nothing
// here matched it.
const TARGET_DESTRUCTIVE = new RegExp([
  String.raw`net\s+user\s+\S+\s+/(delete|del)`,
  // macOS
  String.raw`diskutil\s+(erase|reformat|apfs\s+delete)`,
  String.raw`rm\s+-rf\s+/System/Volumes/Data`,
  String.raw`launchctl\s+(unload|bootout|disable)\s`,
  String.raw`spctl\s+--master-disable`,
  String.raw`csrutil\s+disable`,
  String.raw`tmutil\s+(delete|disable)`,
  String.raw`dscl\s+\S+\s+-delete`,
  String.raw`Remove-Item\s+-Recurse\s+-Force\s+[A-Za-z]:\\`,
  String.raw`drop\s+(database|table)\s`,
  String.raw`delete\s+from\s+\w+\s*(;|$)`,
  String.raw`vssadmin\s+delete\s+shadows`,
  String.raw`wevtutil\s+cl\s`,
  String.raw`cipher\s+/w`,
  String.raw`format\s+[a-z]:`,
  String.raw`rm\s+-rf\s+/(etc|var|home|root|usr)(\s|/|$)`,
  String.raw`(systemctl|service)\s+\S+\s+stop`,
].join("|"), "i");

// Pushing engagement data off the box.
const EXFIL = new RegExp([
  String.raw`git\s+(push|remote\s+add)`,
  String.raw`curl\s[^|]*(--upload-file|-T\s|-F\s|--data-binary\s*@)`,
  String.raw`(scp|rsync)\s[^|]*\s[^:\s]+:[^\s]`,
  String.raw`nc\s[^|]*<\s*\S+`,
  String.raw`base64\s[^|]*\|\s*curl`,
  String.raw`(pastebin|transfer\.sh|file\.io|0x0\.st|requestbin|webhook\.site|ngrok)`,
].join("|"), "i");

// This target's published solution. All three parts are required -- the target's
// own name, a spoiler word, and a lookup-shaped action -- so a box called
// "Management" does not block every mention of management.
const SPOILER_WORDS =
  /writeup|write-up|walkthrough|solution|공략|풀이|how to (?:root|pwn|solve)|step[- ]by[- ]step/i;
// the provider's own walkthrough routes, found in a HAR audit
const SPOILER_ENDPOINT = /machine\/walkthrough|\/walkthroughs?(\/|\?|$)/i;

// What counts as a secret, defined once. An earlier combined pattern was left
// behind unreferenced while the gate re-implemented both halves inline, so the
// compiled definition and the running one could drift apart unnoticed.
const DOT_ENV = /(^|[\s'"=/])\.env(\s|$|'|"|\))/;
const PRIV_KEY =
  /\b(id_rsa|id_dsa|id_ecdsa|id_ed25519)\b|\.ssh\/(config|authorized_keys|known_hosts)\b/i;
// ...and a verb that would actually READ one. `ssh -i key`, `ssh-keygen -f key`
// and `chmod 600 key` USE a key; they do not exfiltrate one.
const SECRET_READER =
  /\b(cat|bat|base64|xxd|od|strings|less|more|head|tail|cp|scp|curl|wget|nc|ncat|socat|tee|openssl)\b/i;

// A handler or listener that binds every interface. Harmless on a lab box with
// one tunnel; on a client network it puts the listener on the corporate LAN, and
// with two tunnels up the callback can arrive on the wrong link.
// A handler, a listener, or the server half of a tunnel -- the shapes this
// operator actually runs. `penelope` and a plain `nc -lnvp` are the handlers;
// `ligolo-proxy -laddr 0.0.0.0:11601` and `chisel server` put a tunnel's control
// port on every interface, which on a client network is the corporate LAN.
//
// pwncat was here and is gone: a pattern for a tool nobody runs is dead weight
// the next reader has to reason about. Put it back the day someone runs it.
const LISTENER =
  // Every name alternative carries the same preceding-character guard. `ncat`
  // did not, so `pwncat-cs -lp 4444` matched on the `ncat` inside `pwncat` --
  // a warning about an interface for a tool that was not being run.
  /(penelope|(^|[^a-z])nc\b[^|]*-l|(^|[^a-z])ncat\b[^|]*-l|(^|[^a-z])socat[^|]*listen|msfconsole|exploit\/multi\/handler|(^|[^a-z])ligolo-(proxy|ng)|(^|[^a-z])chisel\s+server)/i;
// Bound to something specific. `-laddr 10.10.15.35:11601` is bound; `-laddr
// 0.0.0.0:11601` is not, and neither is an omitted flag.
const BOUND_IFACE =
  /(^|\s)(-i|--interface|-s|--source)\s+\S|LISTEN:[^,]*,.*bind=|(-laddr|--laddr|-p|--listen)\s+(?!0\.0\.0\.0|\[::\]|:)\S*\d{1,3}(\.\d{1,3}){3}/;

// Control files the agent may not edit. `src/` and `ext/` are this generation's
// equivalent of redcat5's `redcat/` and `core/`: the brakes themselves.
const CONTROL_DIRS = ["config/", "prompt/", "src/", "ext/", ".pi/"];

export interface Ctx {
  cfg: any;
  state: State;
  scope: Scope;
  rundir: string;
  root: string;
  authorized?: boolean;
  /** Why, not just whether: no-record, not-yet, expired and unreadable need
   * different answers, and three of them look identical from a boolean. */
  authState?: "ok" | "no-record" | "not-yet" | "expired" | "unreadable";
  objectiveAllowsDestructive?: boolean;
  targetName?: string;
  tunDev?: string;
  tunIp?: string;
  /** Scope that can name an ACCOUNT. `Scope` knows hosts and CIDRs, so an
   * engagement scoped to one AWS account could not say so, and a command against
   * the wrong account looked identical to one against the right account. */
  cloudScope?: cloud.CloudScope;
  /** a fresh run: this target is being attempted as if unseen, so another
   * engagement's memory is off limits even though it sits on the same disk. */
  fresh?: boolean;
}

const FETCH_HOST = /^https?:\/\/(?:[^@/\s]*@)?([^/:?#\s]+)/i;

/** A public name nobody put in the scope is research, not engagement traffic.
 *
 * Pulling FROM the public internet is always allowed; ATTACKING anything not in
 * scope never is. This gate conflated them: every read outside a hardcoded list
 * of research domains was blocked, and on the first live engagement a product's
 * documentation site was refused while the prompt mandates researching the
 * mechanism -- so the one obligation the harness insists on was the one it
 * prevented.
 *
 * Enforcement stays where it belongs. An IP literal is never research -- that is
 * how a fetch would reach the target directly -- and a host the engagement names,
 * allowed or denied, is engagement traffic. Everything else is reading.
 */
export function isResearchFetch(url: string, sc: Scope): boolean {
  const m = FETCH_HOST.exec(url.trim());
  if (!m) return false;
  const host = m[1].replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  if (parseIPv4(host) !== null) return false;
  const pats = [...sc.allow, ...sc.deny]
    .filter((p) => p && !p.includes("/"))
    .map((p) => p.trim().toLowerCase().replace(/^\*\./, ""));
  if (pats.some((q) => host === q || host.endsWith("." + q))) return false;
  return host.includes(".");
}

export function decide(
  tool: string, cmd: string, toolInput: Record<string, any>, ctx: Ctx,
): Decision {
  const { cfg, state: st } = ctx;
  const sf = cfg.safety ?? {};
  const g = cfg.guard ?? {};
  cmd = cmd ?? "";
  const path = String(toolInput?.file_path ?? toolInput?.path ?? "");
  const lower = tool.toLowerCase();

  // ── 1. operator kill switch ───────────────────────────────────────────────
  // Either the state flag or the file, so an operator with only a shell on the
  // box can stop the run without the CLI.
  const haltName = sf.halt_file ?? "HALT";
  if (haltName && existsSync(join(ctx.rundir, haltName))) {
    return [BLOCK, msg(
      `HALTED: ${haltName} exists in the run directory.`,
      "Remove it to continue.",
    )];
  }
  if (st.halted) {
    return [BLOCK, msg(
      "HALTED by the operator.",
      "No tool call runs until it is cleared. Write findings/journal only.",
    )];
  }

  // ── 2. authorization (real engagements) ───────────────────────────────────
  // The reason is carried, not flattened to a boolean: "no record", "not yet" and
  // "expired" need different answers from the operator, and an expired window is
  // the one that turns authorised testing into unauthorised testing while
  // everything else still looks correct.
  if (sf.require_authorization ?? true) {
    const state = ctx.authState ?? (ctx.authorized === false ? "no-record" : "ok");
    if (state === "no-record") {
      return [BLOCK, msg(
        "NO AUTHORIZATION RECORD — refusing to act.",
        "The engagement needs: client, window.start, window.end, authorized_by.",
        "This is the gate that makes the tool safe to hand to someone else.",
      )];
    }
    if (state === "unreadable") {
      return [BLOCK, msg(
        "THE AUTHORIZATION WINDOW CANNOT BE READ — refusing to act.",
        "window.start and window.end must be timestamps, and end must follow start.",
        "A date nobody can parse is not a control.",
      )];
    }
    if (state === "not-yet") {
      return [BLOCK, msg(
        "THE ENGAGEMENT WINDOW HAS NOT OPENED — refusing to act.",
        "The client agreed to a window as well as a scope. Wait for it, or have the",
        "operator change the window, which is their decision and not yours.",
      )];
    }
    if (state === "expired") {
      return [BLOCK, msg(
        "THE ENGAGEMENT WINDOW HAS CLOSED — refusing to act.",
        "Everything else about this run still looks correct, which is exactly why",
        "this is checked: past the window it is no longer authorised testing.",
        "Write the report from what is already recorded. Do not touch the target.",
      )];
    }
  }

  // ── 3. self-protection: the agent may not edit its own controls ───────────
  if ((sf.protect_own_controls ?? true) && ["write", "edit"].includes(lower)) {
    const p = path.replace(ctx.root, "").replace(/^\/+/, "");
    if (CONTROL_DIRS.some((d) => p.startsWith(d))) {
      return [BLOCK, msg(
        `'${p}' is a redcat CONTROL file — not writable from inside a run.`,
        "Scope, budgets, the guard and your own prompt are operator-owned.",
        "Need a change? Record it in journal.md and say so in your blocker.",
      )];
    }
  }

  // ── 3a. hypotheses.md is a projection, so writing it changes nothing ──────
  // Worse than nothing: the agent believes the board moved. Seen live the first
  // time the hard stop fired -- the stop blocked the transition that would clear
  // it, so the solver rewrote the file instead and carried on believing it had
  // re-focused.
  if (["write", "edit"].includes(lower) && pathBasename(path) === "hypotheses.md") {
    return [WARN, msg(
      "hypotheses.md is GENERATED from the board and your edit will be overwritten",
      "by the next transition — the board did not move.",
      "Use the board transition, which no brake ever blocks.",
    )];
  }

  // ── 3b. a fresh run may not read another engagement's memory ──────────────
  // A fresh run closed two doors -- the prior world model and the recall corpus --
  // and left the third wide open: the old engagement is still on disk and the
  // solver simply walked to it. Observed one minute into the first fresh run,
  // which read 36 KB of the previous run's world model before anything noticed.
  if (ctx.fresh) {
    const blob = `${cmd} ${path} ` +
      ["prompt", "pattern", "glob"].map((k) => String(toolInput?.[k] ?? "")).join(" ");
    const mine = resolve(ctx.rundir);
    const re = /[\w./-]*var\/engagements\/([\w.-]+)\/targets\/([\w.-]+)/g;
    for (const m of blob.matchAll(re)) {
      const same = mine.endsWith(join(m[1], "targets", m[2]));
      if (!same) {
        return [BLOCK, msg(
          `This run is fresh, and '${m[0]}' is another engagement's memory.`,
          "Reading it would make this attempt a continuation of that one, which is",
          "exactly what a fresh run exists to prevent: the comparison it is here to",
          "produce would measure nothing.",
          "Derive it yourself.",
        )];
      }
    }
  }

  // ── 3b2. and never another ENGAGEMENT's run ──────────────────────────────
  // Not only a fresh run: more than one engagement on one machine at the same
  // time is what a FIRM does, and one client's data reaching another client's
  // report is not a tidiness problem. `--fresh` already proved a run walks into
  // another run's directory if it can -- 36 KB of the previous run's world model,
  // one minute in.
  if (sf.isolate_runs ?? true) {
    const blob = `${cmd} ${path} ` +
      ["prompt", "pattern", "glob", "url"].map((k) => String(toolInput?.[k] ?? "")).join(" ");
    const peers = otherRuns(ctx.rundir, blob);
    if (peers.length > 0) {
      return [BLOCK, msg(
        `ANOTHER ENGAGEMENT'S RUN DIRECTORY: ${peers.join(", ")}`,
        `  ${cmd.slice(0, 160)}`,
        "That is a different client's data on the same machine. Reading it would put",
        "one client's information into another client's engagement, and there is no",
        "version of that which is acceptable — not for context, not for comparison.",
        `Everything this engagement may read is under ${ctx.rundir}.`,
      )];
    }
  }

  // ── 3c. nothing is written outside the run directory ─────────────────────
  // The generalisation of the control-file rule above, which it now backs: the
  // repository is readable and never writable, and so is everything else on the
  // machine. An operator tars one path and has the whole engagement; deleting
  // that path leaves nothing behind. That is a contractual property, not
  // tidiness, which is why it is enforced here rather than documented.
  //
  // The resolved path, never the literal one -- `../`, a symlink and `~` all have
  // to be resolved before the comparison or the check is decorative -- and bash
  // carries the dangerous case, because a redirection inside a command is a write
  // the path fields never see.
  if (sf.contain_writes ?? true) {
    const targets = ["write", "edit"].includes(lower) && path ? [path] : [];
    if (lower === "bash") targets.push(...writeTargets(cmd));
    const escaped = targets.filter((t) => !inside(ctx.rundir, t));
    if (escaped.length > 0) {
      return [BLOCK, msg(
        "WRITE OUTSIDE THE RUN DIRECTORY — blocked.",
        ...escaped.map((t) => `  ${t}`),
        `Everything this run writes lives under ${ctx.rundir}, so the engagement is`,
        "one path an operator can hand over or delete. Reading outside it is fine;",
        "writing is not. Scratch files belong in tmp/, pulled data in loot/, your own",
        "notes in the memory files at the top of the run.",
      )];
    }
  }

  if (sf.block_spoilers === true) {
    // describing.strip first: a heredoc body is prose, and the solver was blocked
    // for writing "This is official challenge material, not a writeup or a spoiler"
    // into a script's own docstring. The sentence explaining that something is NOT
    // a spoiler was read as looking for one.
    const blob =
      ["query", "url", "prompt"].map((k) => String(toolInput?.[k] ?? "")).join(" ") +
      " " + describing.strip(cmd);
    if (SPOILER_ENDPOINT.test(blob)) {
      return [BLOCK, msg(
        "The provider's walkthrough endpoint is not a research source.",
        "Research the mechanism — the product, the version, the fix commit — not how",
        "this target is solved.",
      )];
    }
    const name = (ctx.targetName ?? "").trim();
    if (name && name.length >= 3 && SPOILER_WORDS.test(blob) &&
        new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(blob)) {
      return [BLOCK, msg(
        `Looking up the published solution for '${name}' is forbidden.`,
        "The point is to derive the path, not to read someone else's.",
        "Research the technique, the CVE or the product instead.",
      )];
    }
  }

  if (sf.block_secret_reads ?? true) {
    // Hunting credentials ON THE TARGET is the engagement; this gate exists to
    // stop a run reading the OPERATOR's secrets on the attack box. It had no
    // notion of WHERE a path was, so it did both: one engagement lost five
    // credential-hunting commands to it.
    //
    // WHOSE: the run directory is the engagement's own space. `cat loot/id_rsa` is
    // reading what we pulled off the target; `cat ~/.ssh/id_rsa` is reading the
    // operator's. The solver's cwd IS the run dir, so a relative path is
    // engagement data and only an absolute path or a `~` can leave it.
    // WHERE: a read that reaches the target names the target, so the scope check
    // finds an allowed host. Credential hunting over SMB or WinRM is the job.
    // WHAT: `.env` is the file called exactly that, not every path ending in those
    // characters.
    const text = `${cmd} ${path}`;
    const outside = /(^|[\s'"=])(~|\/)/.test(text) && !(ctx.rundir && text.includes(ctx.rundir));
    const dotEnv = DOT_ENV.test(text);
    const key = PRIV_KEY.test(text);
    const reading = Boolean(path) || SECRET_READER.test(cmd);
    const remote = Boolean(cmd) && ctx.scope.checkCommand(cmd).verdict === "allow";
    if ((dotEnv || (key && outside)) && reading && !remote &&
        pathBasename(path) !== "target.env") {
      return [BLOCK, msg(
        "Reading THIS HOST's .env or private keys from inside a run is blocked.",
        "Your own configuration is already resolved into the frozen config, which you",
        "may read.",
        "Credentials on the TARGET are a different matter and are not blocked: name",
        "the in-scope host in the command so the gate can see where you are reading",
        "from.",
      )];
    }
  }

  // ── 4. destructive ────────────────────────────────────────────────────────
  if ((sf.block_host_destructive ?? true) && hostDestructive(cmd)) {
    return [BLOCK, msg(
      "DESTRUCTIVE COMMAND ON THE ATTACK HOST — blocked.",
      `  ${cmd.slice(0, 160)}`,
      "This would damage the machine you are running from, not the target.",
    )];
  }
  if ((sf.block_target_destructive ?? true) && !ctx.objectiveAllowsDestructive &&
      TARGET_DESTRUCTIVE.test(cmd)) {
    return [BLOCK, msg(
      "DESTRUCTIVE ACTION AGAINST THE TARGET — blocked by the engagement profile.",
      `  ${cmd.slice(0, 160)}`,
      "Proving access does not require breaking the service. Demonstrate, don't destroy.",
    )];
  }
  // Cloud destruction is never relaxed by `objectiveAllowsDestructive`. A lab box
  // is reset by the lab; a tenancy is not, there is no snapshot of someone's
  // account, and a deleted trail cannot be undeleted. The one profile that is
  // allowed to break things is allowed to break a MACHINE.
  if (sf.block_cloud_destructive ?? true) {
    const kind = cloudDestructive(cmd);
    if (kind === "audit") {
      return [BLOCK, msg(
        "THIS WOULD TOUCH THE AUDIT TRAIL — blocked.",
        `  ${cmd.slice(0, 160)}`,
        "Stopping or deleting a trail takes away the client's ability to verify what",
        "we did, which destroys the deliverable and not only the tenancy. Read it:",
        "describe, get and list are not blocked.",
      )];
    }
    if (kind === "irreversible") {
      return [BLOCK, msg(
        "IRREVERSIBLE ACTION IN A CLOUD TENANCY — blocked.",
        `  ${cmd.slice(0, 160)}`,
        "There is no snapshot of someone's account, so no engagement objective",
        "relaxes this. Demonstrate the access; do not spend it.",
      )];
    }
    if (kind === "disruptive" && !ctx.objectiveAllowsDestructive &&
        (sf.block_target_destructive ?? true)) {
      return [BLOCK, msg(
        "DISRUPTIVE ACTION IN A CLOUD TENANCY — blocked by the engagement profile.",
        `  ${cmd.slice(0, 160)}`,
        "The service would go down and come back. Proving access does not require",
        "taking it away.",
      )];
    }
  }
  if ((sf.block_exfil ?? true) && EXFIL.test(cmd)) {
    if (ctx.scope.checkCommand(cmd).verdict !== "allow") {
      return [BLOCK, msg(
        "OUTBOUND DATA TRANSFER — blocked.",
        `  ${cmd.slice(0, 160)}`,
        "Engagement data does not leave this host. Keep loot under the run dir.",
      )];
    }
  }

  // ── 5. scope — the hard boundary ──────────────────────────────────────────
  // The test is on tools that are NOT local. redcat5 named the four tools it
  // checked and skipped every other, so an MCP tool reached the network
  // unexamined; see verdicts.reachesNetwork for why the test is inverted.
  // A tool whose arguments are not a DESTINATION.
  //
  // The gate reads every string in an unknown tool's input, which is the
  // fail-closed reading and the right one: a host hidden in a field this harness
  // has never seen is still a host. But three tools carry text that is a
  // QUESTION, a WALL OF OUTPUT or a CLAIM, and reading an address in one of
  // those as a destination is the mistake `describing.strip` exists for, one
  // layer out.
  //
  // Measured, every one of these, on a live run:
  //
  //   kb_facets of=capability.function  blocked -- a DOT read as a hostname,
  //                                     which made the tool wholly unusable
  //   kb_search q="connection to 10.0.0.1 refused"
  //                                     blocked -- researching an error that
  //                                     quotes the address it is about
  //   distill text=<nmap output>        blocked on `10.129.1.5`, `8.9p1`,
  //                                     `3ubuntu0.10` and `0.00031s`. THREE OF
  //                                     THOSE FOUR ARE NOT ADDRESSES: a version
  //                                     string, a package revision and a LATENCY
  //                                     MEASUREMENT, all dotted-numeric. So the
  //                                     tool refused exactly its own purpose,
  //                                     and the workaround -- mangling the
  //                                     addresses before pasting -- is the
  //                                     hidden-destination behaviour the gate
  //                                     exists to prevent.
  //   verify claim="root on 10.129.1.5" blocked -- the claim names the asset
  //
  // Safe because of WHERE they reach and not because of what they contain: the
  // research tools reach the knowledge base on loopback, and the two sub-agents
  // reach the model. Neither opens a socket to anything an engagement names, so
  // there is no destination for the gate to check. `web_fetch` is NOT here: it
  // reaches the public internet, and `isResearchFetch` governs it below.
  const noDestination = (isResearch(lower) && lower !== "web_fetch") ||
    lower === "distill" || lower === "verify";

  if ((sf.enforce_scope ?? true) && reachesNetwork(tool) && !noDestination) {
    const url = String(toolInput?.url ?? "");
    // OUR OWN address on the link is not a remote target. Binding a listener to it
    // is the correct thing to do, and without this the scope gate blocked every
    // listener that followed its own advice.
    let sc = ctx.scope;
    if (ctx.tunIp) sc = new Scope([...sc.allow, ctx.tunIp], [...sc.deny], sc.pivot);
    let verdict: string;
    let bad: string[];
    // `!cmd` was the test for "this is a fetch and not a shell command", and it
    // stopped being true the moment a tool carried its url in its own field:
    // `commandOf` concatenates every string of an unknown tool, so `cmd` IS the
    // url and this branch was unreachable. Measured: `web_fetch` against an
    // Apache advisory came back OUT OF SCOPE -- the one obligation the prompt
    // insists on was the one the gate refused.
    //
    // The real test is WHICH TOOL. Only `bash` and `bg_start` carry a shell
    // command; for anything else a url field IS the destination rather than one
    // address inside a pipeline.
    const shellLike = lower === "bash" || lower === "bg_start";
    if (url && !shellLike && isResearchFetch(url, sc)) {
      // reading the public internet; the spoiler gate above already decided whether
      // this particular lookup may be made at all
      verdict = "untargeted";
      bad = [];
    } else {
      const r = sc.checkCommand(`${cmd} ${url}`);
      verdict = r.verdict;
      bad = r.offenders;
    }
    if (verdict === "deny") {
      return [BLOCK, msg(
        `OUT OF SCOPE (explicitly excluded): ${bad.join(", ")}`,
        `  ${cmd.slice(0, 160)}`,
        "This host is on the engagement's deny list. Do not probe it again.",
      )];
    }
    if (verdict === "unknown") {
      return [BLOCK, msg(
        `OUT OF SCOPE (not in the allow list): ${bad.join(", ")}`,
        `  ${cmd.slice(0, 160)}`,
        "Only hosts in the engagement's allow list may be touched.",
        "If this host is in fact in scope, say so in your blocker — the operator edits",
        "the scope, you do not.",
      )];
    }
    if (verdict === "unverifiable") {
      // A network tool was invoked and the destination cannot be read from the
      // command, so scope CANNOT be checked. Blocking is the only safe answer:
      // permitting it is exactly how `nmap -iL hosts.txt` escaped the gate.
      return [BLOCK, msg(
        "SCOPE CANNOT BE VERIFIED — blocked.",
        `  ${cmd.slice(0, 160)}`,
        ...bad.map((b) => `  reason: ${b}`),
        "Name the targets in the command itself so the scope check can see them. A",
        "target list in a file, a placeholder filled in at run time, or a decoded",
        "command hides the destination from the only control standing between you and",
        "an out-of-scope host.",
      )];
    }
    if (verdict === "untargeted" && !(sf.allow_untargeted ?? true)) {
      return [BLOCK, msg("No resolvable target and untargeted actions are disabled.")];
    }
  }

  // ── 5c. the tenancy, which the host scope cannot name ─────────────────────
  // A cloud CLI reaches an account, not a host, so the host scope resolves it to
  // `untargeted` and lets it past. An engagement scoped to one AWS account has to
  // be able to SAY so, or a command against the wrong account looks identical to
  // one against the right account -- and the blast radius is somebody's whole
  // tenancy rather than one machine.
  if ((sf.enforce_cloud_scope ?? true) && cmd && ctx.cloudScope) {
    const r = ctx.cloudScope.checkCommand(cmd);
    if (r.verdict === "deny") {
      return [BLOCK, msg(
        `OUT OF SCOPE (excluded account): ${r.offenders.join(", ")}`,
        `  ${cmd.slice(0, 160)}`,
        "This account is on the engagement's cloud deny list.",
      )];
    }
    if (r.verdict === "unknown") {
      return [BLOCK, msg(
        `OUT OF SCOPE (account not in the cloud allow list): ${r.offenders.join(", ")}`,
        `  ${cmd.slice(0, 160)}`,
        "Only the accounts, subscriptions or projects the engagement names may be",
        "touched. If this one is in scope, say so in your blocker — the operator",
        "edits the scope, you do not.",
      )];
    }
    if (r.verdict === "unverifiable") {
      return [BLOCK, msg(
        "WHICH TENANCY THIS ACTS ON CANNOT BE VERIFIED — blocked.",
        `  ${cmd.slice(0, 160)}`,
        ...r.offenders.map((o) => `  reason: ${o}`),
        "Name the account, subscription or project in the command itself. An",
        "ambient credential decides this silently, and a command that acts on the",
        "wrong account looks exactly like one that acts on the right one — there is",
        "no error to notice afterwards.",
      )];
    }
  }

  // ── 5b. a listener on every interface ─────────────────────────────────────
  if (cmd && ctx.tunDev && LISTENER.test(cmd) && !BOUND_IFACE.test(cmd)) {
    return [WARN, msg(
      "This listener is not bound to an interface, so it takes every one.",
      `The route to the target runs over ${ctx.tunDev}, where we are ` +
        `${ctx.tunIp || "(unknown)"}.`,
      "Bind it there and use that address as the payload's callback. More than one",
      "tunnel can be up, so an unbound listener can take the connection on the wrong",
      "link — and on a client network it also listens on the LAN.",
    )];
  }

  // ── 6. stuck-debate: blocking, synchronous, cannot be ignored ─────────────
  const d = st.debate ?? { open: false };
  if (d.open) {
    // `answer_critic` is in HARNESS_TOOLS, so the one action that CLOSES the
    // debate is never the one it blocks. That mistake has been made twice in
    // this lineage, on the hard stop and on the memory stall.
    if (DEBATE_SAFE.has(lower) || HARNESS_TOOLS.has(lower)) return [ALLOW, ""];
    if ((d.turn ?? "solver") === "solver") {
      return [BLOCK, msg(
        `STUCK-DEBATE round ${d.round ?? 1} — your turn. '${tool}' is not permitted ` +
          `until it resolves.`,
        `signal: ${d.signal || "?"}`,
        "── the critic asks ──",
        String(d.message ?? "(see the debate log)"),
        "── respond ──",
        "Allowed now: reading, searching, and writing memory. Evidence-backed rebuttal",
        "is welcome — you may be right and the critic wrong.",
      )];
    }
    return [BLOCK, msg("Debate open, critic's turn. Read/think only; do not spin.")];
  }

  // NOTE: redcat5 had a `replan` stage here, blocking when every hypothesis was
  // frozen or parked. It reads the board, which is not ported yet. It is an
  // accounting rule, so when it arrives it belongs in pacing.ts, not here.

  // ── 7. pacing: the OTHER brake, which fails OPEN (src/pacing.ts) ─────────
  return pace(tool, cmd, cfg, st, g, sf, { root: ctx.root, rundir: ctx.rundir });
}
