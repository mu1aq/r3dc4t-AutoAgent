# What the protocol PERMITS, as opposed to what an implementation does

The question this answers: *is the thing I am about to try even legal here, and
if the answer comes back no, whose no is it — the specification's, or this
build's?*

That distinction decides the next move. A specification saying "no" closes the
idea. A build saying "no" opens a question about the build, and a build that
refuses something the specification allows is usually configured, not patched —
which means it can be configured back.

## The shape of the question

```
  THE SPEC ALLOWS IT, THIS BUILD REFUSES
      configuration or a backport. Find the setting. `SMB signing required`,
      `NTLM disabled`, `AllowUnencryptedTraffic false`, a TLS SECLEVEL, a
      `disable_functions` list: every one of these is a decision somebody made
      and can be read from the target.

  THE SPEC FORBIDS IT, THIS BUILD ALLOWS
      that is the vulnerability, stated. This is the most valuable sentence
      you can write in a finding, because it is the one a vendor cannot argue
      with.

  THE SPEC IS SILENT
      implementation-defined, which means it varies by build and by platform,
      which means it is worth testing rather than reasoning about.
```

## Where to look, by family

Not what the protocol is. What its *document* will tell you.

```
  HTTP            RFC 9110/9112. Read it for what a method, a status and a
                  header are REQUIRED to mean, because the gap between that
                  and what a framework does is where request smuggling,
                  cache poisoning and auth bypass live. The most useful
                  sentences are about parsing ambiguity: two length headers,
                  a header appearing twice, whitespace before a colon.

  TLS             RFC 8446 (1.3) and 5246 (1.2). The useful parts are the
                  handshake messages and what each one commits to: a
                  certificate is presented BEFORE authentication, which is why
                  a cert is an identifier you can collect without credentials.

  SMB             MS-SMB2. Read it for signing, encryption and the session
                  setup sequence. What a server says in NEGOTIATE and SESSION
                  SETUP, before any credential, is a fact about the whole host.

  Kerberos        RFC 4120 plus MS-KILE. Read it for which errors are
                  pre-authentication and which are post: the two enumerate
                  different things, and KDC_ERR_C_PRINCIPAL_UNKNOWN against
                  KDC_ERR_PREAUTH_FAILED is a username oracle the
                  specification itself describes.

  LDAP            RFC 4511. Read it for what an anonymous bind is entitled
                  to, and for the result codes -- 49 with a sub-code is far
                  more informative than "bind failed".

  DNS             RFC 1035 and 8914. Read it for what a resolver is obliged
                  to answer and what it may refuse; extended DNS errors say
                  WHY, where a SERVFAIL says nothing.

  SQL             the dialect's own manual, never a generic one. What is
                  stackable, what is commentable, what a type cast does on
                  error, and whether the engine has a file primitive at all,
                  are all dialect facts.

  SSH             RFC 4253 and 4252. The host key is offered before
                  authentication; the auth methods the server advertises are
                  a fact you get for free, and `publickey,keyboard-
                  interactive` versus `password` changes the whole plan.
```

## How to use it

Ask the document one question, not for a tutorial. The questions that pay:

```
  what is this field ALLOWED to contain?
  what must the server do when two of them disagree?
  what is sent BEFORE authentication, and therefore free to collect?
  which error distinguishes "wrong credential" from "no such principal"?
  what is optional, because optional is what a deployment turns off
```

The last one is the generalisation: **a protocol's optional features are a
deployment's configuration, and a deployment's configuration is the attack
surface that no CVE describes.**

## And the trap

A specification tells you what is legal. It does not tell you what is there. A
plan derived from a document and never checked against the target is the same
mistake as a plan derived from a walkthrough: both skip the step where the target
gets to answer. Read the document to know what a result MEANS, then go and get a
result.
