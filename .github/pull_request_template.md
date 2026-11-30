<!--
  TARGET BRANCH: please retarget this PR to the current generation branch
  (redcat5), not `main`.

  `main` is a read-only mirror that a workflow force-pushes from the newest
  `redcat<N>` branch. Anything merged into `main` is overwritten at the next
  promotion, so a PR against `main` cannot land.

  Change the base with the "base:" dropdown at the top of this page.
-->

## What failure does this prevent?

<!-- One or two sentences. Most of the odd-looking code in this repository is
     defending against a specific past failure; say which one yours addresses. -->

## Checks

- [ ] base branch is `redcat<N>`, not `main`
- [ ] `eval/selftest.sh` passes
- [ ] `python3 eval/replay/test_decide.py` passes
- [ ] `python3 eval/replay/test_classify.py` passes
- [ ] `python3 eval/replay/test_debate.py` passes
- [ ] new enforcement logic has **both** a must-block and a must-allow case
- [ ] no knob table written by hand (`redcat config docs` regenerates `docs/knobs.md`)
- [ ] `[model]` and `.claude/agents/*.md` model lines untouched
- [ ] nothing from `var/` is staged
