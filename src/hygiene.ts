/** Mechanical fixes the harness can make instead of asking for.
 *
 * pi lets a `tool_call` handler rewrite a command's arguments before it runs.
 * That is a capability the predecessor did not have, and the right use for it is
 * the class of failure the recipes rule admits: MECHANICAL, not a judgement.
 * A judgement rewritten behind the model's back is a harness lying to itself.
 *
 * Everything here is announced. The command is changed and the reason is
 * prepended to the result the model reads, because a silent rewrite makes the
 * next failure impossible to debug.
 */

/** A filesystem-wide traversal, whose stderr is one "Permission denied" per
 * unreadable directory and nothing else.
 *
 * Two distinct costs, and the second is the one that matters here:
 *
 *   A raw `nc -lnvp` shell has no PTY and no job control, so thousands of stderr
 *   lines interleaved with stdout is how that session dies. penelope handles it;
 *   a bare socket does not.
 *
 *   And the noise reaches the EVIDENCE. One "Permission denied" line inside a
 *   `find /` dump used to classify the whole result as the mechanism refusing us
 *   -- the rule is narrowed now, but a result that is 9000 lines of denials and
 *   three paths is still a result nobody can read, model included.
 */
// The path is matched where each command actually puts it. An earlier version
// asked for `\s/\s` after the command word, which the command word's own `\s`
// had already eaten, so `find / -perm -4000` -- the exact command this exists for
// -- matched nothing.
const WIDE_TRAVERSAL = new RegExp([
  String.raw`^\s*find\s+(?:-[A-Za-z]+\s+)*\/(?:\s|$)`,
  String.raw`^\s*getcap\s+(?:-\S+\s+)*\/(?:\s|$)`,
  String.raw`^\s*grep\s+(?:-\S+\s+)*-?[rR]\S*\s+(?:-\S+\s+)*\/(?:\s|$)`,
  String.raw`^\s*grep\s+(?:-\S+\s+)*\/(?:\s|$)`,
].join("|"));

/** Already says where stderr goes. */
const HAS_STDERR_REDIRECT = /2>|2>>|&>|>&|\|&/;

/** A command with more than one part. Appending a redirect to
 * `find / -perm -4000 | head` would redirect head's stderr and not find's, so
 * anything compound is left exactly as written. A narrow fix that is always right
 * beats a broad one that is sometimes wrong. */
const COMPOUND = /[|;&]|\$\(|`|<<|>/;

export interface Hygiene {
  command: string;
  note: string;
}

/** -> the rewritten command and what to tell the model, or null to leave it. */
export function quietTraversal(command: string): Hygiene | null {
  if (!command || HAS_STDERR_REDIRECT.test(command)) return null;
  if (COMPOUND.test(command)) return null;
  if (!WIDE_TRAVERSAL.test(command)) return null;
  return {
    command: `${command.trimEnd()} 2>/dev/null`,
    note:
      "[harness] appended 2>/dev/null: a traversal from / emits one permission " +
      "error per unreadable directory, which floods a shell without a PTY and " +
      "buries the paths you are looking for. Redirect it yourself to keep " +
      "stderr, or run it through penelope where stderr is handled.",
  };
}
