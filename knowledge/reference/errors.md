# What an error means, and whose error it is

Three categories, and the third is the one that costs runs.

```
  TRANSPORT            nothing reached the mechanism. You learned NOTHING
                       about your hypothesis. Re-angle; do not record a
                       negative.

  MECHANISM-REFUSED    the mechanism answered, and the answer was no. This is
                       a real negative and it is worth recording WITH DEPTH:
                       "SMB signing is required" is a fact; "SMB did not
                       work" is not.

  AMBIGUOUS            the text could be either, and which one it is changes
                       the next move completely. Resolve it before you
                       conclude anything.
```

## Transport

The packet did not arrive, or the service never got to speak.

```
  connection refused            nothing is listening there, or a RST came back
  connection reset by peer      something terminated it mid-handshake: a
                                middlebox, a TLS mismatch, an IPS
  no route to host              a routing problem, which after a pivot is the
                                usual one
  network is unreachable        your interface, not their service
  operation timed out           silently dropped. A firewall that DROPs looks
                                exactly like a host that is off.
  curl: (7|28|35|52|56)         connect | timeout | TLS | empty reply | recv
  empty reply from server       it accepted and said nothing: often a protocol
                                mismatch (HTTP to an HTTPS port, or the
                                reverse)
```

The distinction that matters inside this category: **REFUSED and TIMED OUT are
different facts**. Refused means something answered with "no listener" — the host
is up and the port is closed. Timed out means nothing answered at all — a filter,
or the host is down. A scan that reports one as the other has mislabelled the
surface, and every hypothesis built on it is built on the wrong map.

## Mechanism-refused

The mechanism spoke. These are verdicts.

```
  authentication failed / logon failure / STATUS_LOGON_FAILURE
  invalid credentials / bad password / The user name or password is incorrect
  KDC_ERR_PREAUTH_FAILED        the password is wrong
  KDC_ERR_C_PRINCIPAL_UNKNOWN   the USER does not exist -- a different fact,
                                and a useful one: it enumerates
  STATUS_ACCOUNT_LOCKED_OUT     stop. You are now changing the client's
                                environment, and a lockout is an incident.
  HTTP/1.1 401 / 403 on a STATUS LINE
  signature verification failed
  permission denied, in an AUTH CONTEXT
```

## Ambiguous, which is where runs are lost

These read like a verdict and are not one.

```
  "permission denied"           On Linux this is ordinary output. One denied
                                line inside a `find /` dump is not a refusal
                                of anything -- it is one unreadable directory
                                out of nine thousand. It is a verdict only in
                                an auth context: an SSH, SMB, WinRM, LDAP,
                                FTP or database exchange.

  "403 Forbidden"               A verdict on a STATUS LINE. Mid-line, inside a
                                directory listing -- `/.ht (Status: 403)` -- it
                                is the content of a successful enumeration,
                                and that 403 is itself a finding: the file
                                exists.

  "404 Not Found"               Never a verdict about the application. It is a
                                verdict about the PATH you guessed. A 404 from
                                a framework that returns 404 for unauthorised
                                routes is indistinguishable from absence, and
                                the way to tell is a timing or length
                                difference, not the code.

  "200 OK"                      Not success. A login form that returns 200
                                with "invalid password" in the body is a
                                refusal with a 200. Read the BODY.

  "command not found"           Tooling, not the target. See
                                reference/tooling.md -- this one is the single
                                most expensive confusion in the list, because
                                it reads as the technique failing.

  "Access is denied."           On Windows, on its own line, a verdict. Inside
                                a listing of files it enumerated, content.

  an empty result               Not "nothing is there". It is "the surface you
                                assumed is not the surface that is there".
                                Re-classify the surface from what you already
                                hold: hostnames, certificate names, bodies,
                                headers, redirects, leaked strings.

  a WAF block page              Everything collected during a block is
                                INCONCLUSIVE, including results you already
                                recorded before you noticed. Rate-limiting has
                                the same property and is quieter.
```

## The rule this file exists for

If you cannot tell which of the three categories a result is in, the result is
AMBIGUOUS, and an ambiguous result is `inconclusive`, never a refutation.
Resolving it is cheap: send something whose answer differs between the two
readings. Guessing is not cheap — it writes a wrong fact into the world model,
and every later decision reads that fact.
