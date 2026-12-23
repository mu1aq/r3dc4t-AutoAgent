# Did the TOOL fail, or did the TECHNIQUE fail?

The most expensive confusion in this work, because the two have opposite
remedies: a tool failure means fix the command, and a technique failure means
abandon the idea. Getting it backwards either buries a live path under a false
negative, or spends the rest of the budget debugging a dead one.

A tool failure is **inconclusive**. It tells you nothing about the target.

## It is the tool when

```
  command not found                      bash
  is not recognized as an internal or
    external command                     cmd
  The term '...' is not recognized as
    the name of a cmdlet                 PowerShell
  CategoryInfo / FullyQualifiedErrorId   PowerShell, any error
  ModuleNotFoundError / ImportError      python
  Traceback (most recent call last)      python, and the last line says which
  Segmentation fault / core dumped       the tool, not the service
  Unable to locate package               apt
  no such file or directory              a path you gave, not a path they have
  certificate verify failed              YOUR trust store
  unsupported protocol / wrong version
    number / sslv3 alert / handshake
    failure                              a TLS version or cipher mismatch on
                                         your side as often as theirs
  code signature / killed: 9             macOS gatekeeper, not the target
  dyld: Library not loaded               macOS linking, not the target
```

## It is the clock, the ticket or the trust when

A category of its own, because these look like refusals and are configuration on
*your* side:

```
  KRB_AP_ERR_SKEW / clock skew too great    your clock. Fix it and retry; the
                                            credential may be perfectly good.
  KRB5_FCC_NOFILE / no credentials cache     you have no ticket, which is not
                                            the same as having a rejected one.
  ccache file is not found                   same.
  KRB_AP_ERR_TKT_EXPIRED                     renew; the principal is still
                                            valid.
  DEFAULT@SECLEVEL                           your OpenSSL policy refusing a
                                            legacy cipher the server offers.
                                            The server is fine.
```

## It is the terminal when

```
  termios.error: Inappropriate ioctl for device
  not a tty / no controlling terminal
  must be run from a terminal
      -> The headless solver has no controlling terminal. A tool that reads
         the terminal at startup dies before it does anything, and penelope
         does exactly that at module level. This is NOT the technique
         failing; the fix is to launch it inside tmux.

  cannot be run interactively / requires an interactive window station
  The WinRM client cannot process the request
      -> A DIFFERENT problem with a different remedy. It is not about a PTY:
         the fix is Enter-PSSession, a proper WinRM channel, or ConPTY.
         Folding the two together names the wrong remedy, which is why the
         harness classifies them separately.
```

## It is the technique when

```
  the mechanism answered and said no    see reference/errors.md
  the protocol does not permit it       see reference/protocols.md
  the version is patched, and the fix
    commit shows the code path is gone  that is a real negative, with depth
  the precondition is absent            "this needs a writable share and the
                                        share is read-only" is a REFUTATION
                                        with its reason, which is the most
                                        useful kind
```

## It is the asset when

Nothing on this channel can answer the question. busybox has no `ss`, macOS has
no `/proc`, a distroless container may have no shell beyond what the exploit
brought, PowerShell in Constrained Language Mode runs cmdlets and refuses .NET
type access.

That is **a fact about the asset, not a failure**, and it is exactly what parking
a hypothesis needs: inconclusive, with the missing capability named. A distroless
container is not a dead end; it is a described one, and the description is what
tells you which capability to go and get.

## The test when you cannot tell

Run the tool against something you KNOW answers — localhost, a host already
proven reachable, a second service on the same box. If it fails there too, it is
the tool. That costs one call and saves the kind of mistake that costs a run.
