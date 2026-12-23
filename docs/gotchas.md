# Gotchas

Every entry here cost a live run. The rule is stated first, then the failure that
earned it, because a rule without its failure gets optimised away by the next
person who finds it inconvenient.

Read this before editing `src/`, `config/` or `ext/`.

## The brakes

**A brake must never block the action it is asking for.**
Every block in this system is cleared by doing the thing it demands, and every one
of those things is a read or a file write. `verdicts.clearsABrake` exempts reads,
memory writes and board transitions from every block. This mistake was made twice:
the hard stop blocked the board transition that would clear it, so the solver
rewrote the projection file instead and carried on believing it had re-focused;
and MEMORY STALL blocked `cat >> journal.md`, the exact action its own message
demanded, on two separate runs. The exemption must be on the ACTION, not on which
tool performed it -- the tool-name exemption covers `write` and `edit`, and the
agent's habitual idiom is a heredoc.

**Never move a rule between `decide.ts` and `pacing.ts`.**
They have opposite failure directions. A bug in scope handling must not let a
packet out; a bug in grind detection must not stop a hunt. They were one function
once, and that function carried both policies in one `try` block -- which is how
the per-hypothesis budget came to warn on 110 consecutive calls and stop nothing.
Add a signal freely. Do not add a third enforcement site.

**A budget that only warns is a log line.**
One hypothesis took 146 calls against a cap of 36 while the guard warned on every
call past it. If a limit matters, it BLOCKS, and it is cleared the way MEMORY
STALL is: by doing what it asks.

**`pacing.pace()` must never throw.**
Any bookkeeping error returns ALLOW with a note. Accounting that breaks the hunt
is worse than accounting that is wrong.

## Configuration

**A knob is read from a FROZEN config, so a resumed run predates it.**
Use `cfg.section?.key ?? default` for anything added after a run can exist, or the
brake that must fail open dies on a missing key instead.

**A knob nothing reads is a wish.**
`config/defaults.toml` carries only the knobs the code reads. The previous
generation shipped 302 lines of them and several had no reader.

**Model settings change only on purpose, in a commit that does nothing else.**
A split generation between the solver and its critic is what a pin exists to
prevent.

**`--model` takes a PATTERN, not an id.**
pi matches it against the models the provider DISCOVERED from the installed
Claude Code CLI. That list holds `claude-opus-5-5` and not `claude-opus-5`, so
asking for `claude-code/claude-opus-5` silently answered on 5.5. An id must be
DECLARED in `.pi/agent/models.json`, and pi must be run with
`--agent-dir .pi/agent`, or the pin is decoration. `test/model.test.ts` fails if
the two files drift apart, because that failure is otherwise silent.

## Classification

**Outcome rules are FIRST MATCH WINS, so order is priority.**
Success markers before inconclusive, because a result can contain both. A shell
prompt in output that also contains the word "timeout" is a shell.

**The fallback for "exited 0, matched nothing" is `inconclusive / ran-clean`.**
Never a success. It used to be a success, and a run that solved nothing reported
282 wins -- every one of them that fallback. Unrecognised evidence is unmeasured
evidence, and saying so is the point.

**A class answers two questions and they are not the same question.**
Did the target ANSWER (`reached`), and was the answer yes. A rule that cannot
tell the two apart belongs in neither. Refutation is `reached = true` with a
negative verdict; effort with `reached = false` is effort.

**Never put `^\s*$` in a classify regex.**
Under multiline it matches any blank line and reads a good multi-line scan as
empty. Emptiness is a code test.

**`permission denied` and a bare `40[13]` are not verdicts.**
On Linux and on the web that text is ordinary output. One denied line inside a
`find /` dump and a gobuster listing containing `/.ht (Status: 403)` both read as
the mechanism refusing. They are kept only in the shapes that ARE a verdict: an
auth context, a protocol status field, or an HTTP status LINE, anchored.

**A local command is `noise`, whatever its contents.**
A tmux capture and a run reading its own log were classified `service-enumerated`
and counted in `reached`.

## Scope

**Text that DESCRIBES a host is not a command that reaches one.**
The safety net reads an IPv4 literal anywhere in a command as a destination, which
is right for `H=10.9.9.9; curl http://$H/` and wrong for prose. A world model
recording "we are 10.10.15.35/23" was blocked OUT OF SCOPE and the memory signal
then warned thirty times for not journaling. Both exemptions -- a heredoc body fed
to a pure writer, and the prose flags of a bookkeeping command -- are gated on the
command WORD, never on the text.

**The heredoc belongs to the command it is attached to, not the first word of the
line.** `ls -la x/ | head; cat >> script.py <<'PY' ...` had its body scanned
because the line begins with `ls`, and Python identifiers in that body were read
as hosts.

**Prose contains parentheses; substitutions execute.**
A finding whose detail read "DC01 denies NTLM outright (SMB2 session setup ...)"
was blocked on the addresses it was describing, because the separator test ran on
the whole string. The test runs on what is LEFT after the prose is dropped.
`$(...)`, `${...}` and backticks disqualify the command wherever they appear,
because they execute inside a double-quoted value.

**"No target" and "a target I cannot see" are opposite situations.**
`unverifiable` is a separate verdict and it BLOCKS. Permitting both is how
`nmap -iL hosts.txt` escaped the gate. There is deliberately no "net tool but
nothing resolved" rule: absence of a target is usually a listener, a `--help` or a
localhost default.

**A token is a host only where the grammar puts one.**
Treating any dotted token as a candidate read `disk.img` as a hostname, and the
cure -- a TLD allowlist -- inverted the failure direction, so a real domain with an
unlisted suffix was not recognised as a host at all and took the allow path.

**Each of these blocked a command whose real target was in scope**, so each is now
a case in `test/scope.test.ts`: `https://8443` in an echoed banner, `SMB 3.1.1`, a
version string containing `0.0.3.17`, `DEFAULT@SECLEVEL=0`, an output filename
ending in `.h`, and `dig @<in-scope> version.bind TXT`.

**Our own address on the link is not a remote target.**
Binding a listener to it is the correct thing to do, and without the exemption the
gate blocked every listener that followed its own advice.

## Dialects

**A gate that knows one dialect fails OPEN on every other.**
Indirection was recognised only in POSIX shells, so `powershell -enc <base64>`,
`IEX (New-Object Net.WebClient).DownloadString($u)`, `iwr $t | iex`,
`certutil -urlcache -f %URL%`, `for /f %i in (hosts.txt)` and
`copy \\dc01\sysvol\x.ps1 .` all resolved to `untargeted` -- which is ALLOWED --
while `base64 -d p.b64 | sh` resolved to `unverifiable`, which is blocked. Measured,
not supposed. For SAFETY the rule is breadth: match every dialect's way of hiding
a destination and accept the false positives. For MEASUREMENT it is the opposite:
a classify rule that fires in the wrong dialect produces a wrong number, which is
worse than no number.

**A UNC path names a host in a position no URL rule looks at.**
`copy \\dc01\sysvol\x.ps1 .` resolved to no host. An ADDRESS there was caught by
the IPv4 safety net; a NAME was invisible.

**`other` is subtracted before complexity is scored, so an unnamed surface
shrinks the budget.** Windows post-exploitation commands -- `Get-ChildItem`,
`whoami /priv`, `reg query`, `wmic` -- match no label, so a Windows phase scores
LOW complexity and gets the SMALLEST per-hypothesis budget. This is the same
defect that was found and fixed for Linux privilege escalation, still open on the
other side. Adding a label is cheap; the cost of not adding one is a brake that
tightens on the target type it cannot describe.

**A Windows tooling failure reads as a clean run.** `command not found` is bash.
Windows says `is not recognized as an internal or external command`, PowerShell
says `The term '...' is not recognized as the name of a cmdlet`, and its errors
carry `CategoryInfo` and `FullyQualifiedErrorId`. None of those match, so the
result exits 0 with output and lands in `ran-clean`: counted as an experiment that
ran. That is the measurement defect the evidence axis exists to prevent,
reintroduced on the other platform.

**The dialect belongs to the CHANNEL, not the asset.** One Windows host answers
PowerShell over WinRM, cmd through an SMB exec, and either through a web shell.

## State

**Defaults must be rebuilt per call, never shared.**
A shallow copy of a module constant let the first write poison it and every later
reset.

**`JSON.stringify`'s second argument is a key FILTER at every depth, not a sort.**
Passing the top-level key names there wrote `"conclusive": {}` and `"critic": {}`
to disk and lost every nested counter. Found by reading the first state file this
harness wrote.

**`hypotheses.md` is a PROJECTION.**
The board lives in state and moves only through a transition. Writing the file
changes nothing and is overwritten -- and worse, the agent believes the board
moved. It was the other way round once, and the model's own spend figure drifted
24x from the enforced one while a rename restarted the budget.

**Transient coordination must not survive a relaunch.**
A stale `.stop` file silently killed every watcher at t=0 on resume in the
generation before last. Watchers exit on a state flag, never on a file.

## The extension

**`LOCAL_TOOLS` is the list, not `TARGET_TOOLS`.**
Name what CANNOT reach the network and check everything else. The previous
generation named the four tools it DID check, so every MCP tool skipped the scope,
exfil and destructive checks; the only reason it never fired is that the MCP
config shipped empty, and that file is the first one a web engagement populates.

**For a tool whose shape is unknown, read every string in its arguments.**
That is the fail-closed reading. It will over-match one day; the alternative
under-matches silently.

**A WARN that only logs is a WARN nobody reads.**
It is prepended to the tool result the model reads next. That channel is the
reason for moving off a hook, so use it.

## Tools

**Never probe a tool by running it.** `penelope --help` with a pipe on stdin
raises `termios.error: (25, 'Inappropriate ioctl for device')` from
`penelope.py:5966`, which calls `termios.tcgetattr(sys.stdin)` at MODULE level --
so the tool is reported absent while working perfectly. Resolve the name on PATH
and never execute. Re-verified on this machine, years after it was first found.

**`sudo` silently defeats a HOME relocation.** `penelope.py:5666` reads
`SUDO_USER` before `HOME` and resolves the home directory from it, so
`sudo penelope` writes its socket and session logs to the invoking user's home and
ignores `HOME=<rundir>/channels` entirely. A client's session transcripts then
outlive the engagement in the operator's home directory.

## Agents

**An observer that cannot block is one a losing run walks past.** redcat4 ran five
model-driven sidecars -- oversee, auditor, sameness judge, surrender gate,
tier-2 labeller -- across two tmux sessions, four prompt files and two jsonl
streams, and `critic.py` recorded why one replaced them: "a losing solver could
ride through all of their one-way notes." The count was not the defect. One-way
was. Anything added as a reviewer gets a blocking channel or it is decoration.

**Split on context and on independence of judgement, never on task type.** An
agent per phase hands the gap across a context boundary, because phases are the
same gap being narrowed. A planner/worker split is the same mistake with better
names: the board and the gap would have to be re-derived in two places.

**Every agent that keeps its own truth diverges.** redcat5 proved it with ONE
agent -- the model's own spend read 2/14 while the guard counted 137/36 for the
same hypothesis. Shared state lives in the session tree and in `state.json`, not
in an agent's head.

## pi itself

**Do not rebuild what pi supplies.** The hook, the curses board, the stream
reader, the attach feed, root discovery, the loop: 1,233 lines of the previous
generation. See [elsewhere.md](elsewhere.md).

**A dialog or a prompt that waits for input stops the session.** Nothing reads or
acts on that tab until it is answered.

**Emoji and Korean are two terminal columns and one source character.** A border
drawn past them lands in a different column for every reader. Diagram interiors
are ASCII only.
