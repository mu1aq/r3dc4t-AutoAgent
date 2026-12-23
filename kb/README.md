# The offline knowledge base

Eight public sources, cloned small, compacted into one sqlite database with one
full-text index, served over loopback, queried as tools.

It answers one half of a question and `knowledge/` answers the other, which is
why both exist and why the order matters: **`knowledge/` tells you what the thing
in front of you MEANS** -- whether an error is transport, a refusal or ambiguous --
and **this tells you what the world knows about it**. Asking the second before the
first is how an ambiguous result gets recorded as a verdict and then researched as
if it were one.

```
  SOURCE                            WHAT IT ANSWERS
  ------                            ---------------
  HackTricks-wiki/hacktricks        prose wiki: protocol behaviour, error
                                    semantics, what a response proves
  swisskyrepo/PayloadsAllTheThings  payload and technique notes, one directory
                                    per vulnerability class -- 67 of them, which
                                    is the vocabulary this corpus is organised by
  GTFOBins/GTFOBins.github.io       what a unix binary can be made to do
  LOLBAS-Project/LOLBAS             the same for signed Windows binaries
  magicsword-io/LOLDrivers          drivers known to be vulnerable or malicious
  nomi-sec/PoC-in-GitHub            CVE -> public proof-of-concept repositories
  0dayCTF/reverse-shell-generator   payload templates, placeholders left in
  exploit-database/exploitdb        47k exploits and the CVE ids they name
```

## Manage it

```sh
docker compose -f kb/compose.yml run --rm update    # fetch + index (minutes)
docker compose -f kb/compose.yml up -d              # serve on 127.0.0.1:8777
docker compose -f kb/compose.yml up -d --build kb    # after a SERVER code change
docker compose -f kb/compose.yml run --rm --build update   # after an INDEXER or
                                                           # sources.tsv change
docker compose -f kb/compose.yml ps                 # is it up
docker compose -f kb/compose.yml logs -f kb         # what it is doing
docker compose -f kb/compose.yml down               # stop; the data survives
docker volume rm redcat6_kb-data                    # throw the data away
curl -s 127.0.0.1:8777/stats                        # what is indexed
curl -s 127.0.0.1:8777/version                      # WHEN, which a report cites
```

In the agent, `/kb` prints the stats and every tool answer carries the index date.

`update` is a one-shot service behind a compose profile, so `up -d` never runs
it. Re-run it whenever the data should be refreshed; PoC-in-GitHub is committed
to daily and the rest change slowly. `KB_REINDEX=1` rebuilds the index from the
cached checkout without cloning again, which is the difference between a
three-minute iteration and a twenty-second one -- and the parsers are where the
bugs are, so that matters.

**`--build`, and nothing less.** The Dockerfile `COPY`s `server/`, `build/` and
`sources.tsv` INTO the image, so every one of these serves stale code without it:

```
  restart                  the image it already has, and the container it already
                           had. Cost half an hour of debugging data that was
                           already correct.
  up -d --force-recreate   a NEW CONTAINER from the OLD IMAGE. This file used to
                           recommend it for a server change, which is wrong and
                           cost two silently-ignored query parameters before
                           anyone noticed.
  run --rm update          likewise: a new source in sources.tsv was not fetched
                           and the new loader was not run, and the output said
                           nothing because the list it read was the old one.
```

## Freshness, which is a correctness property

PoC-in-GitHub is committed to DAILY, so an index is stale the day after it is
built -- and **"no PoC exists" and "no PoC existed when this was indexed" are
different answers that lead to opposite next moves.** So every answer carries the
build date and each source's own HEAD date, `/version` returns them on their own,
and the report prints them: a finding that cites an exploit cites a SNAPSHOT, and
a report whose inputs are unknown cannot be defended.

Two more things the service says rather than guesses:

```
  KB_DISABLE=hacktricks   runs the engagement WITHOUT the wiki and keeps the fact
                          tables. HackTricks is the one playbook-shaped source
                          here, and a client engagement that does not want it
                          should be able to SAY so rather than not ask.

  KB_EXPLOIT_CODE         the 278 MB exploit code tier is opt-in at INDEX time,
                          and the service knows which it is -- so it answers "the
                          code tier is not present for this exploit" rather than
                          "nothing found". Those lead to opposite next moves, and
                          answering the first as the second buries a live path.
```

And one thing it says in the answer itself: **a repository is not evidence.**
`kb_poc` returns links, and a finding that cites a link cites a link. Read it for
the MECHANISM -- the commit that fixed the bug teaches more than the script that
triggers it -- and cite that.

## Size

Git history is the entire reason these repositories are large, and none of it is
wanted. Each is cloned `--depth 1 --single-branch --no-tags --filter=blob:none
--sparse` with a sparse checkout of only the files that get indexed.

```
  repository            git     fetched   indexed
  ----------            ---     -------   -------
  hacktricks            1.3 GB  20 MB     1158 documents
  PayloadsAllTheThings  23 MB   1.6 MB    140 documents, 67 classes
  PoC-in-GitHub         1.0 GB  70 MB     31172 PoC rows
  LOLDrivers            244 MB  small     720 drivers
  LOLBAS                2.2 MB  small     254 binaries, 501 capabilities
  GTFOBins              1.2 MB  small     478 binaries, 731 capabilities
  reverse-shell-gen     1.1 MB  small     134 templates
  exploitdb (index)     --      10 MB     47776 exploits, 31k CVE links
  exploitdb (code)      --      278 MB    opt-in: KB_EXPLOIT_CODE=1
  ----------            ---     -------   -------
  image 61 MB, index 110 MB, source cache ~90 MB, nothing outside docker volumes
```

The checkout is thrown away after indexing: `rm -rf /tmp/src` is part of the
update command, and `/tmp` in that container is a 2 GB tmpfs, so the fetch never
touches disk.

## Why local

Two reasons, and the second is the one that matters on a client.

```
  pi SHIPS NO WEB TOOLS.  There is no WebSearch and no WebFetch, so an agent on
  pi has no research capability at all unless one is built. `web_fetch`
  (src/web.ts) is now the live half; this is the offline half and remains the
  FIRST choice for the reason below. See docs/elsewhere.md.

  RESEARCH IS TELEMETRY.  An engagement that looks up a technique against
  github.com tells github.com, and anyone watching that traffic, what is being
  researched and therefore what is suspected about the target. These queries
  leave no trace outside the attack host. That is also why the service binds to
  127.0.0.1 and not to every interface.
```

## Licence and provenance -- read this before shipping it to anyone

Checked against each repository rather than remembered:

```
  SOURCE                            LICENCE
  ------                            -------
  GTFOBins                          GPL-3.0
  LOLBAS                            GPL-3.0
  LOLDrivers                        Apache-2.0
  PoC-in-GitHub                     CC0-1.0
  reverse-shell-generator           MIT
  exploit-database/exploitdb        GPL-2.0
  HackTricks                        NO LICENSE FILE in the repository
```

That last line is the one that matters for a product. GitHub's licence API reports
none, so the terms are whatever the project states elsewhere, and the project has
historically published under a NonCommercial Creative Commons licence.
Redistributing that content inside a product sold to someone is a question for a
lawyer, not for this file.

The architecture already answers it, and this is the second reason for the shape
rather than a coincidence: **the image contains our code and no content.** The
fetch, the indexer and the server are ours; every byte of knowledge is cloned on
the machine that runs `update`, from the original source, by the operator who runs
it. Shipping this to a pentest firm ships a fetcher, exactly as `apt install
exploitdb` ships a package that pulls from Exploit-DB rather than a copy of it.

Two consequences to keep:

```
  NEVER BAKE THE DATA INTO THE IMAGE.  It would be convenient and it would turn a
  fetcher into a redistribution. The data lives in a named volume for this reason
  as much as for the refresh cadence.

  KEEP sources.tsv HONEST.  It carries the licence of every source next to the
  clone URL, so the question is answerable without re-deriving it. A source whose
  licence is unclear is marked as unclear.
```

## The doctrine, and how this does not break it

This project says, in `docs/goal.md` and in the knowledge base's own admission
rule: **no playbooks**. A recipe for a judgement call substitutes someone else's
answer for the reasoning the system exists to exercise.

SIX of these eight sources are fact tables and fit the rule as written. "What can
`tar` be made to do", "is this driver known to be vulnerable", "does a public PoC
exist for this version", "does an exploit exist for this platform", "what is the
correct quoting for this payload in this dialect" are all FACTS, and the last one
is mechanics, which the recipes rule admits explicitly.

**TWO are playbook-shaped, and that number went up.** HackTricks was the one
exception; PayloadsAllTheThings is the second, and it is the more directly
procedural of the two -- it is organised by vulnerability class and its pages are
payloads to paste. Saying that plainly is the point of this paragraph: the
exposure is what keeps the rule honest, and a second exception recorded as if it
were the first would be the rule quietly eroding.

Why it is in anyway: the 67 classes are a VOCABULARY, and that is the half worth
having. "What is this class of bug called, and what does a payload for it have to
contain" is a question about the mechanism; "paste this string" is not, and the
file answers both without distinguishing them. The controls are the same three as
for HackTricks and none of them is new:

```
  the tool description SAYS it is playbook-shaped, and says what to read it for
  -- what the protocol permits, what a response proves, why the payload has the
  shape it has. A technique you cannot explain is one you cannot debug.

  the routing rule does not change: route by the QUESTION you have, never by the
  service in front of you. `knowledge/` answers what your result MEANS; this
  answers what the world knows.

  and if a run is observed following either of them as a checklist, the answer is
  to narrow what `kb_search` returns from that source -- `KB_DISABLE=payloads`
  removes it while keeping the fact tables -- and not to add a rule to the prompt.
  A prompt rule against a thing the tool hands over is a rule that loses.
```

## Endpoints

```
  /search?q=&source=&limit=&width=
                                full text across every source; returns ids and a
                                snippet. `width` is the snippet in TOKENS, 8-64,
                                default 24 -- enough to recognise a hit and too
                                few to judge one, which is why the next call is
                                /doc.
  /doc?id=&q=&offset=&limit=    one document, in line ranges. Pass the same `q`
                                and `matches` names the LINES the words are on,
                                so the next call is offset=<line> rather than a
                                scroll. The line search is a literal substring
                                and NOT the FTS tokenizer: a reader asking where
                                a string is wants that string, not a stemmed
                                relative of it -- and when a search hit was
                                stemmed, `matches` is empty and says so.
  /binary?name=&function=       GTFOBins and LOLBAS capabilities. `function`
                                searches what the binary DOES (shell, file-read,
                                Download) and the privilege it applies IN
                                (suid, sudo, User, SYSTEM), because "which
                                binaries give me SUID" is the second question.
                                An extension is stripped from both sides, since
                                LOLBAS says Certutil.exe and GTFOBins says tar.
  /poc?cve=CVE-2024-23897       public PoC repositories, most-starred first
  /payload?kind=&os=&name=      payload templates
  /driver?name=                 LOLDrivers by name or SHA256
  /exploit?cve=&id=&platform=&type=&q=&code=
                                Exploit-DB. Metadata by default; `id` with
                                `code=1` returns the source, and says plainly
                                when the code tier was not fetched rather than
                                answering "nothing found".
  /facets?of=&contains=&limit=  what VALUES a column holds, with a count each.
                                With no `of`, the facets themselves. This is how
                                you find out that `function=suid` is a thing to
                                ask for: a guess that misses returns an empty
                                answer that reads exactly like "nothing is known
                                about that".
  /stats                        what is indexed, and how big
  /version                      WHEN it was indexed, and each source's own HEAD
                                date. A finding that cites an exploit cites a
                                SNAPSHOT, so a report prints this.
  /healthz
```

The container runs read-only, drops every capability, sets
`no-new-privileges`, mounts the data volume read-only and keeps a 16 MB tmpfs
for `/tmp`. It is a query service over a local file; it needs nothing else.

## Which tool answers which question

Routed by the QUESTION and never by the service in front of you -- a reference
organised by service becomes a playbook, and a playbook gets followed instead of
understood. The agent gets this routing from the `redcat-knowledge` skill
(`knowledge/SKILL.md`); this is the same table for a human reader.

```
  "what is POSSIBLE with what is installed here?"
      kb_binary        name=tar when you found one, function=suid when you know
                       what you need and not what is available. A fact table.

  "does a public exploit exist for this version?"
      kb_exploit       by CVE, platform, type or id. Without code=1 you get the
                       metadata, which is usually the whole answer.
      kb_poc           the PoC index. A REPOSITORY IS NOT EVIDENCE.

  "the mechanics of quoting, encoding, a reverse shell"
      kb_payload       placeholders left in: {ip}, {port}, {shell}.

  "this Windows host loads a third-party driver"
      kb_driver        by name or SHA256. Also a REPORT finding in its own
                       right: a vulnerable signed driver on a client's estate
                       is one whether or not it was used.

  "I have an error string / a protocol behaviour / a version"
      kb_search        then kb_doc on an id it returns, with the same q so it
                       tells you which line to read.

  "what can I even filter on?"
      kb_facets        the vocabulary each filter takes, with counts.
```

And one ordering rule that matters more than the table. `knowledge/` answers
**what the thing in front of you MEANS** -- is this error transport, a refusal, or
ambiguous -- and this answers **what the world knows about it**. Ask the second
before the first and an ambiguous result gets recorded as a verdict and then
researched as if it were one.

## In pi

`ext/kb.ts` registers eight tools -- `kb_search`, `kb_doc`, `kb_facets`,
`kb_binary`, `kb_poc`, `kb_exploit`, `kb_payload` and `kb_driver` -- plus a `/kb`
command that prints the stats. Point it elsewhere with `REDCAT_KB=http://host:port`.

`src/kb.ts` is the other direction: the HARNESS asking it a question the agent
should not have to remember to ask. When an enumeration finds a SUID binary,
what that binary can be made to do is a fact about THAT ASSET and goes in
`recon/`, next to the other things the asset can do.

```sh
pi --agent-dir .pi/agent -e ./ext/redcat.ts -e ./ext/kb.ts --model redcat/pinned
```

Every one of those tools passes through `decide()` like any other, and
`127.0.0.1` is in the research-host floor in `src/scope.ts`, so a knowledge base
query resolves to `untargeted` and is allowed without widening the engagement's
scope.
