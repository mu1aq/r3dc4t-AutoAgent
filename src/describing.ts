/** Text that DESCRIBES a host is not a command that reaches one.
 *
 * extract()'s safety net reads an IPv4 literal anywhere in a command as a
 * destination, which is right for `H=10.9.9.9; curl http://$H/` and wrong for the
 * two places this project writes prose into a command line. Both were found on
 * live engagements, and both disabled a mechanism rather than merely annoying
 * someone:
 *
 *   * A heredoc fed to a pure writer. `cat > worldmodel.md <<EOF` recording "we
 *     are 10.10.15.35/23" was blocked OUT OF SCOPE, and the memory signal then
 *     warned thirty times for not journaling.
 *   * The prose flags of a local bookkeeping command. A finding whose --detail
 *     named the addresses the target had leaked was blocked on those addresses,
 *     and the board transition -- the action every brake asks for -- was blocked
 *     on a filename inside its own reason.
 *
 * Both exemptions are gated on the command WORD, never on the text: a second
 * command, a substitution, or a flag that names a host puts the whole string back
 * under the check.
 */
import { NET_TOOLS } from "./nettools.ts";
import { basename, quote, segments, split } from "./shlex.ts";

/** Remove the parts of a command that are prose about hosts, not reaches. */
export function strip(command: string): string {
  return stripRecordProse(stripHereStrings(stripDataHeredocs(command)));
}

/** PowerShell's here-string, which is the same problem in another dialect.
 *
 * `@" ... "@` and `@' ... '@` must start on their own line and the terminator
 * must be at column 0, which is what makes this safe to match: a quoted `@"`
 * inside a one-line command is not a here-string. Today the body is scanned as if
 * it were commands, so a world model written through `Set-Content` hits exactly
 * the failure the POSIX heredoc exemption was written for.
 */
const HERESTRING = /@(['"])\r?\n([\s\S]*?)\r?\n\1@/;
const HERESTRING_G = new RegExp(HERESTRING.source, "g");

// PowerShell's writers: the cmdlets that put text in a file and cannot execute
// it. `Invoke-Expression` is deliberately absent, and so is `&`.
const PS_WRITERS =
  /(^|[\n;|]\s*)(set-content|out-file|add-content|write-output|echo|write-host|tee-object)\b/i;

function stripHereStrings(command: string): string {
  if (!command.includes("@") || !HERESTRING.test(command)) return command;
  if (!PS_WRITERS.test(command)) return command;
  // An executor anywhere in the pipeline puts the body back under the check.
  if (/(^|[\n;|]\s*)(iex|invoke-expression|invoke-command|start-process|&\s*\{)/i.test(command)) {
    return command;
  }
  const stripped = command.replace(HERESTRING_G, (_m, q) => `@${q}\n${q}@`);
  const toks = words(stripped);
  if (toks.some((t) => NET_TOOLS.has(basename(t)))) return command;
  return stripped;
}

// Commands that write or print their input and cannot execute it. The command
// WORD is what makes a heredoc body data rather than code: `bash <<EOF` runs its
// body, `cat > file <<EOF` does not.
const WRITERS = new Set(["cat", "tee", "printf", "echo"]);
const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_]\w*)\1\s*\n([\s\S]*?)^[ \t]*\2[ \t]*$/m;
const HEREDOC_G = new RegExp(HEREDOC.source, "gm");

function words(text: string): string[] {
  try {
    return split(text);
  } catch {
    return text.split(/\s+/).filter(Boolean);
  }
}

/** Drop heredoc BODIES when the command cannot execute them and touches no network.
 *
 * Found on the first live engagement. The agent's memory discipline is a local
 * file write -- `cat > worldmodel.md <<EOF` -- and extract()'s safety net reads an
 * IPv4 literal ANYWHERE in the text as a destination. So a world model recording
 * "current: external attacker on tun0 (10.10.15.35/23)" was blocked OUT OF SCOPE,
 * as was a journal entry that quoted a shell pipeline. The agent could not record
 * what it had learned, and the memory signal then warned it thirty times for not
 * journaling. Disk-as-memory is how a run survives a context window, so this was
 * not a nuisance: it disabled the mechanism.
 *
 * Three conditions, all required, and the first is the one that keeps this safe:
 *   * every segment that OWNS a heredoc is a pure writer -- `bash`/`sh`/`python
 *     <<EOF` execute their body and are therefore never stripped;
 *   * no token anywhere is a network tool;
 *   * the text actually contains a heredoc.
 */
function stripDataHeredocs(command: string): string {
  if (!command.includes("<<") || !HEREDOC.test(command)) return command;
  const stripped = command.replace(HEREDOC_G, (_m, _q, tag) => `<<${tag}\n${tag}`);
  // Judge the COMMAND, never its data. Tokenising the whole text would read a
  // journal entry that quotes `nmap -p- 10.9.9.9` as an invocation of nmap, which
  // is how a record of a past scan got blocked as a new one.
  const toks = words(stripped);
  if (toks.length === 0) return command;
  // The heredoc belongs to the command it is attached to, not to the first word of
  // the line. `ls -la var/har/ | head; cat >> script.py <<'PY' ...` had its body
  // scanned because the line begins with `ls`, and Python identifiers in that body
  // -- re.I, urllib.error.HTTPError, e.code -- were read as hosts.
  for (const seg of segments(command)) {
    if (!seg.includes("<<")) continue;
    const w = words(seg);
    if (w.length === 0 || !WRITERS.has(basename(w[0]))) return command;
  }
  if (toks.some((t) => NET_TOOLS.has(basename(t)))) return command;
  return stripped;
}

// These commands write the local index and open no socket, so the PROSE they
// carry is a description, never a destination. Flags that name a host are NOT in
// this list: --target-host still goes through the net.
const PROSE_FLAGS = new Set([
  "--title", "--detail", "--rationale", "--repro", "--remediation",
  "--verified-by", "--text", "--note",
  // the board's own reasons, which are prose by definition
  "--claim", "--because", "--missing",
]);
// `hypothesis` was missing, so a board transition -- the action every brake asks
// for -- was blocked on a filename inside its own reason.
const RECORD_CMDS = new Set(["findings", "hypothesis", "note", "notes", "learn"]);

/** Drop the VALUES of describe-only flags on a local bookkeeping command.
 *
 * Same failure as stripDataHeredocs, different syntax, seen on the same
 * engagement: a finding whose --detail read "the DC leaked 10.8.1.1, 10.8.0.1,
 * 192.168.37.1" was blocked OUT OF SCOPE. Recording that a host was MENTIONED by
 * the target is not touching that host.
 *
 * Safe because of the gate, not the parsing: this only applies when the command
 * word is redcat and the subcommand opens no socket.
 */
function stripRecordProse(command: string): string {
  let toks: string[];
  try {
    toks = split(command);
  } catch {
    return command;
  }
  if (toks.length < 2 || basename(toks[0]) !== "redcat") return command;
  if (!RECORD_CMDS.has(toks[1])) return command;
  // A second command could be anything -- but the test has to run on what is LEFT
  // after the prose is dropped, not on the whole string. Prose contains
  // parentheses: a finding whose --detail read "DC01 denies NTLM outright (SMB2
  // session setup ...)" failed this check and was blocked OUT OF SCOPE on the
  // addresses it was describing. Substitutions are different: `$(...)`, `${...}`
  // and backticks EXECUTE inside a double-quoted value, so they disqualify the
  // command wherever they appear.
  if (["$(", "${", "`"].some((x) => command.includes(x))) return command;
  const rest: string[] = [];
  const out: string[] = [];
  let skip = false;
  for (let tok of toks) {
    if (skip) {
      skip = false;
      continue;
    }
    if (PROSE_FLAGS.has(tok)) {
      skip = true; // drop the flag's value, keep the flag
    } else if (PROSE_FLAGS.has(tok.split("=", 1)[0])) {
      tok = tok.split("=", 1)[0];
    } else {
      rest.push(tok);
    }
    out.push(tok);
  }
  if ([";", "&", "|", "<", ">"].some((c) => rest.join(" ").includes(c))) return command;
  return out.map(quote).join(" ");
}
