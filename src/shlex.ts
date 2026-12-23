/** POSIX word splitting, because the scope check reads command GRAMMAR.
 *
 * Python got this from shlex. A token is a host only where the command's grammar
 * puts one -- a positional argument of a network tool, the value of a host flag --
 * so the splitter has to agree with the shell about what a token is. Quoted text
 * is one token, and a backslash escapes the next character outside single quotes.
 */
export class ShlexError extends Error {}

export function split(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      if (c === "'") quote = null;
      else cur += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === "\\" && i + 1 < s.length && '"\\$`\n'.includes(s[i + 1])) cur += s[++i];
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c as '"' | "'";
      has = true;
      continue;
    }
    if (c === "\\") {
      if (i + 1 < s.length) {
        cur += s[++i];
        has = true;
      }
      continue;
    }
    if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
      continue;
    }
    cur += c;
    has = true;
  }
  // An unbalanced quote is how shlex.split raises, and both callers fall back to a
  // whitespace split when it does. Same contract.
  if (quote) throw new ShlexError("No closing quotation");
  if (has || cur) out.push(cur);
  return out;
}

/** shlex.quote: wrap in single quotes unless the token is already safe. */
export function quote(s: string): string {
  if (s === "") return "''";
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
  return "'" + s.replace(/'/g, "'\"'\"'") + "'";
}

/** The command word of a path-shaped token: /usr/bin/nmap -> nmap. */
export function basename(tok: string): string {
  const parts = tok.split("/");
  return parts[parts.length - 1].toLowerCase();
}

/** Split a command line into the segments that run separately. */
export function segments(command: string): string[] {
  return command.split(/\|\||&&|[;|&]/);
}

/** PowerShell and cmd word splitting, because POSIX rules are wrong for both.
 *
 * `split` above is POSIX: right for the attack host, wrong for target-side text.
 * PowerShell escapes with a BACKTICK, takes `''` as an escaped quote inside a
 * literal string, and has `$( )`, `@( )` and `&{ }`. cmd escapes with `^`,
 * expands `%VAR%` and `!VAR!`, and treats a backslash as a path separator rather
 * than an escape -- which is why running POSIX splitting over `C:\Users\x` eats
 * the separators and produces `C:Usersx`.
 *
 * This is for MEASUREMENT, never for the scope gate. Scope extraction stays
 * dialect-BLIND and takes the union of every dialect's way of naming a
 * destination, because an unrecognised dialect is a gap in the only control
 * between the model and the network.
 */
export function splitPowerShell(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote === "'") {
      // '' is an escaped quote inside a literal string -- the one place
      // PowerShell agrees with SQL and disagrees with POSIX.
      if (c === "'" && s[i + 1] === "'") {
        cur += "'";
        i++;
      } else if (c === "'") quote = null;
      else cur += c;
      continue;
    }
    if (quote === '"') {
      if (c === "`" && i + 1 < s.length) cur += s[++i];
      else if (c === '"' && s[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') quote = null;
      else cur += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c as '"' | "'";
      has = true;
      continue;
    }
    if (c === "`") {
      if (i + 1 < s.length) {
        cur += s[++i];
        has = true;
      }
      continue;
    }
    if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
      continue;
    }
    cur += c;
    has = true;
  }
  if (quote) throw new ShlexError("No closing quotation");
  if (has || cur) out.push(cur);
  return out;
}

export function splitCmd(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let has = false;
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    // ^ escapes the next character, and only OUTSIDE quotes: inside a quoted
    // string cmd passes it through literally.
    if (c === "^" && !quoted && i + 1 < s.length) {
      cur += s[++i];
      has = true;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
      has = true;
      continue;
    }
    if (/\s/.test(c) && !quoted) {
      if (has || cur) out.push(cur);
      cur = "";
      has = false;
      continue;
    }
    cur += c;
    has = true;
  }
  if (has || cur) out.push(cur);
  return out;
}

/** Split by the dialect, falling back to POSIX. `unknown` takes POSIX, because
 * the attack host is POSIX and that is where an unlabelled command came from. */
export function splitFor(dialect: string, s: string): string[] {
  if (dialect === "powershell") return splitPowerShell(s);
  if (dialect === "cmd") return splitCmd(s);
  return split(s);
}
