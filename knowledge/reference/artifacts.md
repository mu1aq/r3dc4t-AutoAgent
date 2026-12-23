# What an artifact proves, and what it only suggests

You are holding something: a file, a hash, a token, a certificate, a name, a
path, a leaked string. The question is not "what is it". The question is **what
does it establish, and what would it unlock** — and those are the two columns the
inventory asks for, because the half that makes a chain visible is the held
information, and it is the half that gets skipped.

Order of what a thing buys, which is the loop's own ranking:

```
  new access > new credential > new surface > new fact
```

## Credentials and credential-shaped things

```
  a cleartext password          PROVES nothing until it authenticates
                                somewhere. SUGGESTS the password POLICY and
                                the naming habit, which is the part that
                                generalises: Summer2024! tells you the next
                                one is probably Autumn2024!, and that is
                                worth more than the one you hold.

  an NT hash                    Authenticates directly over SMB, WinRM and
                                LDAP without ever being cracked. Cracking it
                                is for the password POLICY, not for access.

  a Kerberos ticket             Scoped: to a service, a principal and a
                                lifetime. A TGT is a credential; a service
                                ticket is access to ONE service. The
                                difference decides the next hop.

  a private key                 Check the PASSPHRASE before you plan around
                                it, and check WHOSE it is -- the comment field
                                and the matching authorized_keys entry name
                                the account it opens.

  an API token / JWT            Decode it; do not verify the signature for
                                information you can read. The claims name the
                                issuer, the audience, the subject and the
                                expiry, and the audience is the one that tells
                                you WHERE it works.

  a session cookie              Scoped by domain, path and flags. What it
                                proves is a session; what it unlocks depends
                                on whether the application rebuilds authority
                                from it per request.
```

A credential is a hypothesis until it authenticates. Record it as held
information with what it would unlock; do not record it as access.

## Identity material

```
  an SSH host key fingerprint   STRONG identity for the HOST. Same
                                fingerprint at two addresses is one machine.
                                Different fingerprint for the same NAME is a
                                proxy, a load balancer, or somebody else's
                                host -- never a merge.

  a TLS certificate             The subject and SANs are the names the
                                operator thinks this service has, which
                                routinely include internal names and the
                                other hosts on the same deployment. The
                                FINGERPRINT identifies; the SUBJECT suggests.

  a machine SID / server GUID   STRONG identity for a Windows host.

  a MAC address                 Corroborating, and only on the same segment.
```

## Paths, names and strings

The highest-yield artifacts, and the most ignored.

```
  a path in an error message     Proves the application's layout and often its
                                USER and install root. A stack trace is a
                                description of the code you are attacking.

  an internal hostname           A name the outside should not know is a fact
                                about the network's shape. It is also, often,
                                resolvable from inside and not from outside,
                                which is the pivot's whole value.

  a redirect target              Where the application thinks you should go
                                names a trust relationship, and an open one
                                names a second application.

  a version string               Only useful with the CHANGELOG. A version is
                                not a vulnerability; the commit that fixed the
                                bug is the evidence, and that is what to look
                                for.

  a build hash / favicon hash    Corroborating identity, and a way to
                                recognise the same deployment at a second
                                address.

  a username format              One real username gives you the FORMAT, and
                                the format plus a name list is an enumeration.
```

## Files

```
  a configuration file           What it names is usually worth more than
                                 what it configures: a database host, a
                                 service account, a path, an upstream.

  a backup / .bak / ~ / .swp     The content of the file as it was, including
                                 the credential that was removed from the
                                 live one.

  a database dump                A credential store AND a user list AND the
                                 password policy, in one artifact.

  a binary                       What it links, what it reads at startup,
                                 what it runs as, and what it trusts about
                                 its input. The CVE for it is a question for
                                 the knowledge base; what IT does is a
                                 question for reading it.

  a log                          What the application thinks happened, which
                                 is how you confirm an action landed without
                                 a visible response.
```

## The question to finish with

For every artifact in hand, two sentences:

```
  this PROVES: ...
  this would UNLOCK: ...
```

If the second sentence is empty, the artifact is a fact and nothing more, and
should be recorded as one. If it is not empty, it is a hypothesis with a
falsifying test already attached — which is the cheapest kind there is.
