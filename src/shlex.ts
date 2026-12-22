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
