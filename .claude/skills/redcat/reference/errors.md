# Error and status semantics — did the mechanism speak?

The only question this file answers: **did my test reach the thing I was testing?**
Facts only; what to do next is your call.

## The distinction that matters

- **Mechanism refused** → a real negative. The thing evaluated your input and said
  no. Record it with tested depth and confidence.
- **Never arrived** → you learned *nothing* about your hypothesis. Transport,
  tooling, encoding, throttling. Re-angle. Treating this as a refutation is the
  most common way a live path gets buried.

## Transport — never arrived

| Signal | Means |
|---|---|
| `connection refused` | nothing listening on that port *at that moment* |
| `connection reset` | something listened, then tore down — often a proxy/WAF/protocol mismatch |
| `no route to host` / `network is unreachable` | routing or firewall, not the service |
| `curl: (7)` | could not connect | 
| `curl: (28)` | operation timed out — no verdict reached |
| `curl: (35)` / `(56)` | TLS handshake or recv failure — protocol layer, not auth |
| `empty reply from server` | connected, got nothing back — not an answer |

## Mechanism refused — a real negative

| Signal | Means |
|---|---|
| `STATUS_LOGON_FAILURE` | credentials evaluated, rejected. The account/password pair is wrong |
| `STATUS_ACCOUNT_DISABLED` / `_LOCKED_OUT` | account exists, is not usable — existence is now a FACT |
| `STATUS_ACCESS_DENIED` | authenticated, then authorization refused — a privilege statement, not an auth one |
| `KDC_ERR_PREAUTH_FAILED` | key wrong; principal exists |
| `KDC_ERR_C_PRINCIPAL_UNKNOWN` | principal does not exist — enumeration result |
| `KDC_ERR_S_PRINCIPAL_UNKNOWN` | the *service* SPN does not exist |
| HTTP `401` | credentials wanted/rejected by the app |
| HTTP `403` | identity accepted, action refused — read it as a privilege boundary |
| `authentication failed` (SQL/SMTP/FTP) | evaluated and rejected |
| `signature verification failed` | the crypto path ran; your key or canonicalization is wrong |

## Ambiguous — resolve before concluding

| Signal | Why ambiguous |
|---|---|
| HTTP `404` | absent, or present-but-hidden. Compare response size/timing against a known-absent path |
| HTTP `500` | your input reached code and broke it — often *more* interesting than a 200 |
| `429` / `rate limit` | every result in this window is now untrustworthy, including earlier ones |
| `permission denied` (local) | yours, or the target's? Name which side before recording it |
| empty result set | the query ran and matched nothing, or the query never ran |
| `command not found` / `ImportError` | your tooling, not their posture |
| `termios.error` / `Inappropriate ioctl for device` | **no PTY.** You have no controlling terminal, so a tool that reads the terminal at startup died before doing anything. The tool is fine. Launch it inside tmux |

## No PTY is not a failed technique

You run without a controlling terminal. Any handler, debugger or REPL that touches
the terminal at startup will die at import, not at the point it would have worked:

```
termios.error: (25, 'Inappropriate ioctl for device')
```

That says nothing about the target, the payload, or the listener. It says the
process had no terminal. Start it in tmux and drive it with `send-keys`; the same
command then runs normally. Recording this as a refuted vector throws away a
working path — which is why it is classified `inconclusive / no-pty` rather than a
negative.

Tools known to need this: a reverse-shell handler (`penelope`, `pwncat-cs`),
`msfconsole`, `gdb`, and anything that prompts.

## Throttling contaminates history

Once you see throttling, results collected *just before it* are suspect too.
Re-test anything you concluded in that window; a false negative recorded under
rate limiting looks exactly like a real one.
