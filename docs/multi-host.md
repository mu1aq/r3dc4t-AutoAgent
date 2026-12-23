# More than one machine: the map, identity, and what happens when the address changes

The bar is not "it also works on a network". It is finding the path through a
network FAST and in the right direction. That needs a map, and a map needs two
things this project does not have: an asset identity that is not an address, and
a vantage point attached to every reachability claim.

## 1. Where the single-host assumption actually is

Not in the prompt. The prompt already assumes no single host and tells the agent
to re-derive the surface it is facing. It is in the data model, in four places,
and each one is checkable.

```
  COVERAGE HAS NO HOST AXIS
      redcat/index.py surface_coverage() is GROUP BY s.surface with no target
      in it. On a ten-host engagement that collapses ten hosts into one row:
      "web  calls=200  <- effort, no verdict" cannot say WHICH host was never
      reached. The query that is supposed to answer "what did we not cover"
      cannot express the question on more than one machine.

  EVERYTHING IS KEYED ON AN ADDRESS
      events.target is a string, taken from the first host the scope extractor
      resolved. classify.targetKey() returns host or host:port. An address is
      treated as the identity of the thing at that address.

  THERE IS NO VANTAGE POINT
      "10.0.5.7:445 answered" is recorded as a fact about the world. It is
      actually a fact about a RELATION: reachable FROM the attack host, over
      this route, at this time. After a pivot, every such fact is suspect in
      both directions -- things become reachable, and things stop being
      reachable. probes/position.md was meant to be exactly this and was never
      written.

  THE RUN DIRECTORY IS PER TARGET
      redcat5's unit was var/engagements/<engagement>/targets/<target>/, with
      its own state, its own board and its own budget per TARGET. So the unit
      of reasoning stayed one machine even though the unit of authorisation
      was a network.
```

One thing survives by accident and is worth keeping deliberately:
`verdicts.fingerprint()` normalises every IPv4 literal to the token `IP` before
hashing, so repeat detection still recognises the same command against a
renumbered host. That is the only place in the harness where an address is
already treated as incidental.

## 2. Asset identity: the address is an observation, not the name

An asset is identified by evidence that survives renumbering. An address is one
more observation ABOUT it, scoped to a vantage point.

```
  STRONG -- one match merges two addresses into one asset
      SSH host key fingerprint
      TLS certificate fingerprint, and its subject and SANs
      SMB machine SID, server GUID, NetBIOS and DNS name
      machine GUID / product ID from a shell
      a marker we planted ourselves, once we have write access: the cheapest
      and most certain identifier there is, and the only one we control

  CORROBORATING -- never merges alone, raises confidence
      MAC address, on the same L2 segment
      Kerberos SPNs registered to the host
      OS build number plus boot time, correlated across observations
      HTTP Server, X-Powered-By, an app build hash, a favicon hash
      an open-port fingerprint, in the same order with the same banners

  DISQUALIFYING -- the signals that mean DO NOT merge
      different host key for the same name  -> a proxy, a load balancer, or
                                               someone else's host
      two addresses answering simultaneously with the same strong id
                                            -> multi-homed, which is a merge
                                               with TWO interfaces, not one
                                               address
```

Why it matters more on a pivot than anywhere else: the far side of a tunnel
renumbers the SAME machine. A host that was `10.10.15.42` from outside is
`172.16.3.8` from the foothold, and under address-keying that is two assets, two
coverage rows, two budgets, and a board that can open the same hypothesis twice
without noticing.

## 3. The map is a graph, and the gap is a path in it

The privilege map the loop already asks for -- current position to objective, every
hop between -- is a path query the moment there is more than one machine.

```
  NODES        assets, identified as above

  NODE FACTS   addresses, per vantage point
               names, OS, roles, domain membership
               services, and for each service what it CAN DO (the inventory)

  REACHABILITY EDGES
               from VANTAGE v, asset A is reachable on ports P, via route R
               (interface, tunnel, proxy chain), observed at time T.
               A reachability fact without a vantage is not a fact.

  TRUST EDGES  credential C authenticates to asset A as principal P
               asset A trusts domain D; principal P is local admin on A
               we hold a session on A as user U
               A can reach B even though WE cannot -- the most valuable edge
               on the graph, and the reason to enumerate from every foothold

  THE GAP      the shortest path from our current position to the objective,
               weighted by what each hop costs and what it would gain. The
               ranking formula the loop already uses -- confidence x gap
               closed / cost -- becomes computable over this graph instead of
               being a judgement the agent makes from prose.
```

This is also what makes the direction good rather than merely parallel. Without
the graph, "which host next" is answered by recency. With it, it is answered by
which asset most shortens the path to the objective.

## 3a. The channel object already exists: it is penelope

The design above asks for a channel record -- asset, how we reach it, which
dialect it answers, which vantage it is from. penelope 0.21.0 already keeps all of
it, and exposes it over a unix socket, so this is a thing to READ rather than a
thing to build.

```
  penelope.py:2122   self.ip = _socket.getpeername()[0]
                     the remote address, bound AT CONNECTION TIME. Not parsed
                     out of a prompt, which matters: a target's shell output is
                     attacker-controlled text relative to us, and a compromised
                     host can lie about where it is.
  penelope.py:2345   hostname, OS, system, arch, user -- it runs its own identity
      ..2386         probe, and the Windows branch parses `Host Name:` and
                     `OS Name:`, the same strings the host-identified classify
                     rule matches.
  penelope.py:2215   self.name = f"{hostname}{ip}{system}"  -- a channel id
  penelope.py:2235   self.directory = basedir/"sessions"/name -- per-session logs
  penelope.py:6082   a JSON server on a unix socket, started as a daemon thread
  penelope.py:6085   the socket path is ~/.penelope/mcp.sock, so it follows HOME
```

The socket's methods are the API this harness needs:

```
  list_sessions      id, name, ip, port, type, subtype, source,
                     hostname, system, arch, cwd
  get_session_info
  exec               run a command IN a named session and get the result
  upload / download
  kill_session
```

`exec` is the one that collapses the problem. A target-side command sent through
it runs on a channel whose id, address, hostname and OS are already known, so the
vantage comes for free, the dialect detection has somewhere to put its answer, and
nothing is inferred from shell banter. The command still passes `tool_call` like
any other, so `decide()` governs it unchanged.

Two operational facts, both verified rather than assumed:

```
  HOME RELOCATES IT.  `HOME=<rundir>/channels penelope -i tun0 -p 4444` puts the
  socket and every session log inside the run directory, which Phase 1 requires
  and which the default does not: the default is ~/.penelope, in the operator's
  home, where a client's session transcripts would outlive the engagement.

  DO NOT SUDO IT.  penelope.py:5666 reads SUDO_USER before HOME and resolves the
  home directory from it, so `sudo penelope` writes to the invoking user's home
  and ignores the relocation entirely. Bind a port above 1024, or grant
  CAP_NET_BIND_SERVICE, rather than reaching for sudo.
```

The companion `mcp_penelope.py` is not installed on Kali, so the socket is spoken
to directly with JSON. That is simpler than an MCP client, not harder.

## 4. What happens when the address changes

Four distinct events, and they need different answers.

```
  WE PIVOT, SO OUR VANTAGE CHANGES
      Every reachability edge from the old vantage stays true and stays
      labelled with that vantage; nothing is deleted. What is required is
      RE-ENUMERATION from the new one, because the newly reachable set is the
      entire reason the pivot was worth making. The inventory gate applies
      again at the new position: a new vantage is a new asset surface, so new
      facts are arriving again and Initial Access from here is braked until
      they stop.

  A KNOWN ASSET APPEARS AT A NEW ADDRESS
      Match on a strong identifier, merge, and re-key the accounting. Merging
      must move coverage, effort and the board with it, or a merge halves the
      recorded effort and the next decision is made on a number that is wrong
      by a factor of two.

  OUR OWN ADDRESS CHANGES
      A new tunnel, a renewed DHCP lease, a second interface. Three things
      depend on it and all three are already in the code: the scope exemption
      for our own address, the listener-binding warning that names the
      interface, and the callback address a payload is given. redcat5 resolved
      this with `ip route get <target>`, which answers both questions at once
      and is authoritative when more than one tunnel is up. That resolution
      has to be RE-RUN per pivot, not cached per run.

  THE ADDRESS IS REUSED BY A DIFFERENT MACHINE
      DHCP, a rebuilt host, or a NAT. This is the dangerous one, because
      nothing errors: the old facts are simply wrong now. A strong identifier
      that CHANGES for the same address is the signal, and the response is to
      split the asset, not to update it -- the old observations belong to the
      old machine and deleting them would silently rewrite history.
```

The scope side of this is already decided and already built: scope follows a
pivot, derived from the route table as ranges rather than as literals, because
the far side of each hop is created at run time. The control is DISCLOSURE -- the
report names the ranges entered by derivation -- and not refusal. What is missing
is not the permission to go there; it is the map of what is there.

## 4a. In a cloud tenancy there is no host at all

"Any environment" includes cloud, and cloud breaks four of this document's
assumptions rather than extending them. Measured first, because the scope gate is
silent on every one of these -- they all resolved to `untargeted`, which is
allowed:

```
  untargeted   aws s3 ls s3://client-backups --recursive
  untargeted   aws sts get-caller-identity
  untargeted   az vm list --subscription <id>
  untargeted   gcloud compute instances list --project client-prod
  untargeted   kubectl get secrets -A
  untargeted   aws s3 rm s3://client-backups --recursive
  untargeted   aws cloudtrail delete-trail --name main
```

The destructive ones are blocked now, by a rule of their own and one that a lab
profile cannot relax -- a lab resets a machine and nobody resets an account. The
rest is design, and the four assumptions are these:

```
  THE ASSET IS A PRINCIPAL, NOT A MACHINE
      An ARN, a resource id, a tenant plus subscription plus object id. A host
      key fingerprint and a machine SID identify nothing here, and the strong
      identifiers in section 2 do not apply. `aws sts get-caller-identity` is
      this world's `id`.

  SCOPE IS NOT AN ADDRESS RANGE
      It is an account, a subscription, a project, a region, an ARN prefix. The
      Scope class knows hosts and CIDRs and nothing else, so an engagement scoped
      to one AWS account cannot say so, and a command against the wrong account
      looks identical to a command against the right one.

  LATERAL MOVEMENT IS ROLE ASSUMPTION
      sts:AssumeRole, `az login --identity`, workload identity federation. The
      vantage is a CREDENTIAL, not a network position, and the pivot leaves no
      route in the route table for pivot.py to read.

  REACHABILITY IS PERMISSION, NOT ROUTING
      There is no `ip route get`. The map's reachability edge becomes "principal
      P may call action A on resource R", which is what an enumeration of IAM
      actually produces -- and the most valuable edge is still the one section 3
      names: this principal can reach something we cannot.
```

Two things cloud makes BETTER, and they are worth saying because they are rare:

```
  ATTRIBUTION IS AUTOMATIC.  Every API call lands in CloudTrail, the Activity Log
  or Cloud Audit Logs with a source address and a user agent, so the client can
  match what they saw to what was authorised without us building anything. That
  is the egress requirement satisfied by the platform -- and it is also why
  stopping a trail is destruction of the DELIVERABLE and not only of the tenancy.

  THE METADATA SERVICE IS THE BRIDGE.  169.254.169.254 is where the host world
  and the cloud world meet: an SSRF becomes a credential becomes a tenancy. The
  ssrf label already matches it, so the one path that crosses between the two
  models is the one already visible.
```

And one cost: enumeration spends money. A broad CloudWatch or Config query bills
the client, so the rate and burst accounting needs a cost dimension it does not
have, and "we enumerated thoroughly" can arrive as an invoice.

## 5. Budget and parallelism across hosts

```
  PER-HYPOTHESIS BUDGET      already scales on observed complexity -- hosts,
                             segments, auth realms, credential-chain depth --
                             which is the right input. Nothing sets
                             state.complexity.band, so it scales at medium
                             for everything right now.

  PER-ASSET EFFORT           does not exist. A run can spend its whole budget
                             on one host of twenty and no counter notices,
                             because coverage has no host axis.

  PARALLEL ACROSS HOSTS      the cheapest wall-clock there is: ten hosts
                             enumerate concurrently or they enumerate for ten
                             times as long. Needs the background shell and
                             sub-agents that pi does not ship, and
                             ctx.fork for independent hypotheses.

  RATE LIMITING              is per target in the config and the burst counter
                             in state is a single global bucket with one
                             `target` field. On a network that is wrong in
                             both directions: it throttles a ten-host sweep as
                             if it were one host, and it fails to notice ten
                             times the load on one host arriving from ten
                             workers.
```

## 6. What this changes in the plan

The run directory layout stated in the checklist was per-target, which bakes in
exactly the assumption this document is about. It becomes engagement-scoped, with
assets inside it:

```
  var/runs/<engagement>/
      logs/           state.json, the harness's own records
      sessions/       pi's session JSONL
      recon/          collected and ORGANISED information
          map.json      the asset graph: nodes, addresses per vantage,
                        reachability and trust edges
          assets/<id>/  per-asset inventory: what it can do, what we hold
      findings/
      loot/
      tmp/
      journal.md worldmodel.md hypotheses.md recall.md
```

One board, one budget and one map for the engagement; the asset is a dimension of
the data rather than a directory with its own state. That is the change that makes
"which host next" answerable at all.
