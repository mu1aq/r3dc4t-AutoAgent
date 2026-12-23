# Did the mechanism speak?

The loop's central question, and the one the harness classifies on every result.
Two axes, and collapsing them is how a run that solved nothing once reported 282
wins.

```
                        did the TARGET answer?      was the answer YES?
  conclusive_success    yes                         yes
  conclusive_failure    yes                         no
  inconclusive          NO                          --
  noise                 it never touched the target --
```

`reached` is the first column. Refutation requires it to be TRUE with a negative
verdict. Effort with it FALSE is effort, not evidence.

## The fallback, and why it is not a success

A command that exits 0, produces output and matches no rule is classified
`inconclusive / ran-clean`. It used to be a success, and that is exactly how the
282 happened: a 200-OK page, an sqlmap run that found nothing, and `sudo -l` with
no entries were all "a command exited 0".

**Unrecognised evidence is unmeasured evidence, and saying so is the point.** If
you see `ran-clean` on something you believe was conclusive, the result is real
and the RULE is missing — say so in the journal rather than arguing with the
label, because a rule added for one target is a rule that fires wrongly on the
next.

## What counts as the mechanism answering

```
  it answered YES
      a shell prompt, a uid, an authenticated session, a secret in the
      output, a file read that should not have been readable, a port that
      responded with its banner, a privilege the system itself reports --
      `(ALL) NOPASSWD`, `SeImpersonatePrivilege Enabled`, a capability with
      +ep

  it answered NO
      an authentication exchange that refused, a protocol status FIELD, an
      HTTP status LINE, a KDC error, a signature that failed to verify --
      each of these is the mechanism under test stating its position

  it did not answer
      transport errors, timeouts, tooling failures, a WAF page, a rate
      limit, an empty result, and anything you cannot categorise
```

## The three traps, each of which has cost a run

```
  EXIT 0 IS NOT SUCCESS
      It means the tool ran. On a target whose evidence no rule recognises,
      that fallback once classified a 200-OK page, an sqlmap dump and
      `sudo -l` all as wins.

  A BLOCKED RESULT POISONS THE ONES BEFORE IT
      If you are being throttled or WAF-blocked, every result collected in
      that window is inconclusive -- including the ones you already recorded
      as negatives. Re-test them, or mark them unresolved.

  A LOCAL COMMAND IS NOISE, WHATEVER IT CONTAINS
      Reading your own log, capturing your own tmux pane, or grepping your
      own notes can contain every success marker there is. None of it is the
      target speaking.
```

## Before you write a verdict

Three sentences. If you cannot write all three, the result is inconclusive.

```
  what SPOKE:        which mechanism, on which asset, over which channel
  what it SAID:      the specific evidence, quoted
  how DEEP it got:   where in the exchange it stopped, because a negative at
                     the handshake and a negative at authorisation are
                     different facts about the same service
```
