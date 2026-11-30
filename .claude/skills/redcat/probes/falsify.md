# Probe: designing a test that could kill the hypothesis

A hypothesis you cannot falsify is a wish, and confirming evidence for a wish is
free. Before running anything, fill this in.

```
claim        : what is true if this holds
because      : the OBSERVATION that suggests it (cite the event, not a hunch)
privilege    : what I gain if it holds — which hop does it close?
falsify by   : the single test whose result would kill it
expect if TRUE : ...
expect if FALSE: ...
```

If the last two lines read the same, stop: the test cannot discriminate and
running it will only produce the feeling of progress. Change the test.

## Choosing between candidate tests

Prefer, in order:

1. The test that **eliminates the most hypotheses at once**, whichever way it goes.
2. The test whose **two outcomes look most different**.
3. The test that is **cheapest and least noisy** against the target.

A test that can only confirm — never refute — is worth less than one that can do
either, even if the confirming one sounds more exciting.

## After the result

- Falsified → record it as a negative with tested depth. That is progress: the
  board is shorter and the map is truer.
- Confirmed → verify it independently before it enters `worldmodel.md`. The result
  you expected is exactly where false wins hide.
- Neither → see `probes/conclusiveness.md`. You have not tested anything yet.
