# The offline knowledge base

Six public sources, cloned small, compacted into one sqlite database with one
full-text index, served over loopback, queried as tools.

```
  SOURCE                            WHAT IT ANSWERS
  ------                            ---------------
  HackTricks-wiki/hacktricks        prose wiki: protocol behaviour, error
                                    semantics, what a response proves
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
docker compose -f kb/compose.yml up -d --force-recreate kb   # after a code change
docker compose -f kb/compose.yml ps                 # is it up
docker compose -f kb/compose.yml logs -f kb         # what it is doing
docker compose -f kb/compose.yml down               # stop; the data survives
docker volume rm redcat6_kb-data                    # throw the data away
curl -s 127.0.0.1:8777/stats                        # what is indexed
```

`update` is a one-shot service behind a compose profile, so `up -d` never runs
it. Re-run it whenever the data should be refreshed; PoC-in-GitHub is committed
to daily and the rest change slowly. `KB_REINDEX=1` rebuilds the index from the
cached checkout without cloning again, which is the difference between a
three-minute iteration and a twenty-second one -- and the parsers are where the
bugs are, so that matters.

`restart` restarts the container with the image it already has. After changing
the server, `up -d --force-recreate kb` is the command; `restart` silently serves
the old code, which cost half an hour of debugging data that was already correct.

## Size

Git history is the entire reason these repositories are large, and none of it is
wanted. Each is cloned `--depth 1 --single-branch --no-tags --filter=blob:none
--sparse` with a sparse checkout of only the files that get indexed.

```
  repository            git     fetched   indexed
  ----------            ---     -------   -------
  hacktricks            1.3 GB  20 MB     1158 documents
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
  pi has no research capability at all unless one is built. See
  docs/from-claude-code.md.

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

Four of these six sources are fact tables and fit the rule as written. "What can
`tar` be made to do", "is this driver known to be vulnerable", "does a public PoC
exist for this version", "what is the correct quoting for this payload in this
dialect" are all FACTS, and the last one is mechanics, which the recipes rule
admits explicitly.

HackTricks is the exception and is playbook-shaped. It is kept because the
mechanism explanations in it are worth having, and the exposure is what keeps it
honest: the `kb_doc` tool description says to read it for what the protocol
permits and what a response proves rather than as a list of steps, and the
routing rule stays the same -- route by the QUESTION you have, never by the
service in front of you. A technique read and not understood is the failure this
whole system is built to avoid, and no amount of local indexing changes that.

## Endpoints

```
  /search?q=&source=&limit=     full text across every source; returns ids
  /doc?id=&offset=&limit=       one document, in line ranges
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
  /stats                        what is indexed
  /healthz
```

The container runs read-only, drops every capability, sets
`no-new-privileges`, mounts the data volume read-only and keeps a 16 MB tmpfs
for `/tmp`. It is a query service over a local file; it needs nothing else.

## In pi

`ext/kb.ts` registers `kb_search`, `kb_doc`, `kb_binary`, `kb_poc`,
`kb_payload` and `kb_driver`, plus a `/kb` command that prints the stats. Point
it elsewhere with `REDCAT_KB=http://host:port`.

```sh
pi --agent-dir .pi/agent -e ./ext/redcat.ts -e ./ext/kb.ts --model redcat/pinned
```

Every one of those tools passes through `decide()` like any other, and
`127.0.0.1` is in the research-host floor in `src/scope.ts`, so a knowledge base
query resolves to `untargeted` and is allowed without widening the engagement's
scope.
