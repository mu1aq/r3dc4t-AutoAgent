# Designing the test that would kill it

A hypothesis you cannot falsify is a wish. The board refuses to open one without
the test, and this is how to write it.

## The form

```
  CLAIM        one sentence, about a MECHANISM, not about an outcome.
               "The upload endpoint stores files under the webroot without
               validating the extension" -- not "I think I can get a shell".

  TEST         the single thing whose result would kill the claim.

  IF TRUE      what you expect to see.
  IF FALSE     what you expect to see instead.

  GAIN         what the claim buys if it holds, in the gap's own terms:
               new access > new credential > new surface > new fact.
```

**If IF TRUE and IF FALSE read the same, the test is worthless.** That is the
whole check, and it catches most of what goes wrong. A test whose two outcomes
look identical cannot move the board, and running it is spending an attempt to
learn nothing.

## What makes a test discriminating

```
  IT TARGETS THE MECHANISM, NOT THE OUTCOME
      "Does the parameter reach a SQL string?" is discriminating. "Does
      sqlmap find anything?" is not: a negative there is consistent with the
      mechanism existing and the tool missing it.

  IT HAS A DIFFERENT ANSWER UNDER THE TWO HYPOTHESES
      A 403 that appears for both "no such file" and "forbidden" discriminates
      nothing. A timing difference, a response LENGTH, a different error
      string, or a side channel the application did not intend to expose,
      does.

  IT IS THE SMALLEST THING THAT PROVES IT
      The point is the verdict, not the exploit. Reading one file proves the
      traversal; you do not need to read every file. Opening one session
      proves the credential; you do not need to pull the whole database --
      and on a client engagement you must not.

  IT IS CHEAP ENOUGH TO BE WRONG ABOUT
      A test costing a fifth of the budget is a commitment, not a test. If
      the cheap version of the question exists, ask it first.
```

## Two negatives that are not the same

```
  REFUTED     the mechanism answered, and the answer was no. Record it with
              depth: WHAT answered, WHAT it said, and how deep the test
              reached. "Signing is required, so a relay cannot land" closes
              a family of hypotheses, not one.

  UNTESTABLE  nothing reached the mechanism. You learned nothing. PARK it
              and name the capability you are missing -- a credential, a
              route, a tool, a foothold -- and come back when you have it.
```

Marking the second as refuted is the single most common way this work fails, and
it fails invisibly: the board looks like progress while the budget drains. The
harness refuses a refutation whose every attempt came back inconclusive, which is
a backstop and not a substitute for asking the question yourself.

## When a test keeps coming back inconclusive

The hypothesis is not wrong; the EXPERIMENT is. Three ways out, in order of
cost:

```
  change the oracle      the same mechanism, a different thing to observe:
                         timing instead of content, an error instead of a
                         success, a log instead of a response
  change the vantage     the same test from a position where the mechanism is
                         reachable. This is usually what a pivot buys.
  change the capability  name what you lack and park it. That is a result.
```
