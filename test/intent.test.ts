/** The process names an intent; the channel resolves it.
 *
 * The property that matters is that a resolution emits a NORMALISED FACT.
 * `/proc/net/tcp` is hexadecimal and will never match a regex written for
 * `LISTEN`, so a layer that only picks a command and hands the text back has
 * moved the problem rather than solved it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CAPABILITY_PROBE, VOCABULARY, byId, exhausted, readProbe, resolve, unknownCapability,
} from "../src/intent.ts";

const posix = () => {
  const c = unknownCapability("posix");
  c.userland = "gnu";
  c.present = ["ss", "netstat", "python3", "lsof"];
  c.interpreters = ["python3"];
  c.proc = true;
  return c;
};

test("the capability probe answers all five questions in one command", () => {
  const out = [
    "/bin/bash",
    "uid=33(www-data) gid=33(www-data) groups=33(www-data)",
    "Linux 5.15.0-91-generic",
    "HAS_PROC",
    "HAVE:python3", "HAVE:awk", "HAVE:ss", "HAVE:netstat",
  ].join("\n");
  const cap = readProbe("posix", out);
  assert.equal(cap.userland, "gnu");
  assert.equal(cap.proc, true);
  assert.deepEqual(cap.interpreters, ["python3", "awk"]);
  assert.ok(cap.present.includes("ss"));
  assert.equal(cap.privilege, "uid=33(www-data) gid=33(www-data)");
  // and Constrained Language Mode is a capability, not a failure: PowerShell runs
  // cmdlets and refuses .NET type access, so a resolution reaching for a type is
  // not available even though PowerShell is
  const ps = readProbe("powershell", "5.1.19041.3803\nvagrant\nConstrainedLanguage");
  assert.ok(ps.absent.includes("dotnet-types"));
  assert.equal(ps.userland, "windows");
  assert.ok(CAPABILITY_PROBE.posix.includes("HAVE:"));
});

test("resolutions are ordered by the quality of the EVIDENCE, not by preference", () => {
  const got = resolve("listening-sockets", posix()).map((r) => r.id);
  assert.equal(got[0], "listening-sockets/ss", got.join(" "));
  // /proc/net/tcp has to be decoded, so it is last among the ones that work
  assert.equal(got[got.length - 1], "listening-sockets/proc");
  // ...and nothing from another dialect is offered
  assert.equal(got.some((id) => id.includes("get-nettcp")), false);
});

test("busybox has no ss, and the vocabulary knows it", () => {
  const bb = unknownCapability("posix");
  bb.userland = "busybox";
  bb.proc = true;
  const got = resolve("listening-sockets", bb).map((r) => r.id);
  assert.equal(got.includes("listening-sockets/ss"), false);
  assert.ok(got.includes("listening-sockets/netstat"));
  // and ps aux is the usual first casualty, so -ef is there for it
  assert.ok(resolve("processes", bb).some((r) => r.id === "processes/ps-ef"));
  assert.equal(resolve("processes", bb).some((r) => r.id === "processes/ps-eo"), false);
});

test("macOS has no /proc, which decides half the fallbacks", () => {
  const mac = unknownCapability("posix");
  mac.userland = "bsd";
  mac.proc = false;
  const got = resolve("listening-sockets", mac).map((r) => r.id);
  assert.equal(got.includes("listening-sockets/proc"), false);
  assert.ok(resolve("host-identity", mac).some((r) => r.id === "host-identity/sw_vers"));
});

test("/proc/net/tcp is decoded, which no pattern for LISTEN could ever do", () => {
  // 0100007F:1F90 is 127.0.0.1:8080, little-endian per octet, and 0A is
  // TCP_LISTEN. This is the case that proves a resolution must normalise.
  const proc = [
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt",
    "   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000  00000000",
    "   1: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000  00000000",
    "   2: 0100007F:8B1E 0100007F:9A3C 01 00000000:00000000 00:00000000  00000000",
  ].join("\n");
  const facts = byId("listening-sockets/proc")!.parse(proc);
  assert.deepEqual(facts.map((f) => `${f.address}:${f.port}`), ["127.0.0.1:8080", "0.0.0.0:22"]);
  assert.equal(facts[0].intent, "listening-sockets");
  assert.equal(facts[0].via, "listening-sockets/proc");
});

test("two forms of the same question produce the SAME fact", () => {
  // The whole point of the layer: `ss` and `netstat` differ in text and agree in
  // meaning, and the consumer reads the meaning.
  const ss = "tcp   LISTEN 0      128          0.0.0.0:22        0.0.0.0:*    users:((\"sshd\",pid=1,fd=3))";
  const ns = "tcp        0      0 0.0.0.0:22              0.0.0.0:*               LISTEN      1/sshd";
  const a = byId("listening-sockets/ss")!.parse(ss)[0];
  const b = byId("listening-sockets/netstat")!.parse(ns)[0];
  assert.equal(a.address, b.address);
  assert.equal(a.port, b.port);
  assert.equal(a.proto, b.proto);
  assert.equal(a.process, "sshd");
  assert.equal(b.process, "sshd");
  // ss puts the local address FIFTH and netstat FOURTH. A pattern loose enough
  // to take both read the PEER port off a netstat line, so every socket came
  // back on port 0 -- the parsers go by column position now.
  assert.equal(a.port, 22);
  assert.equal(b.port, 22);
  // and a CONNECTED socket is not a service
  assert.deepEqual(byId("listening-sockets/netstat")!.parse(
    "tcp        0      0 10.0.0.1:443   10.0.0.9:51234   ESTABLISHED 9/nginx"), []);
  // BSD netstat -an writes the port after a DOT
  assert.equal(byId("listening-sockets/netstat-an")!.parse(
    "tcp4       0      0  *.22                   *.*                    LISTEN")[0].port, 22);
});

test("ps -ef and ps -eo land in the same fact shape", () => {
  const ef = "root       812     1  0 09:12 ?        00:00:01 /usr/sbin/sshd -D";
  const eo = "812 root     /usr/sbin/sshd -D";
  const a = byId("processes/ps-ef")!.parse(ef)[0];
  const b = byId("processes/ps-eo")!.parse(eo)[0];
  assert.equal(a.pid, 812);
  assert.equal(b.pid, 812);
  assert.equal(a.user, "root");
  assert.equal(b.user, "root");
});

test("identity is normalised across dialects", () => {
  const unix = byId("our-identity/id")!.parse("uid=0(root) gid=0(root) groups=0(root),27(sudo)")[0];
  assert.equal(unix.root, true);
  assert.deepEqual(unix.groups, ["0(root)", "27(sudo)"]);
  const win = byId("our-identity/whoami-all")!.parse([
    "USER INFORMATION",
    "corp\\svc_backup S-1-5-21-1004336348-1177238915-682003330-1109",
    "BUILTIN\\Administrators S-1-5-32-544 Enabled by default",
    "SeBackupPrivilege             Back up files   Enabled",
  ].join("\n"))[0];
  assert.equal(win.user, "corp\\svc_backup");
  assert.equal(win.admin, true);
  assert.deepEqual(win.privileges, ["SeBackupPrivilege"]);
});

test("'nothing here can answer that' is a FACT, with the capability named", () => {
  // Exactly what parking a hypothesis needs: inconclusive with the missing
  // capability named, not a false negative about the target. A distroless
  // container is not a dead end; it is a described one.
  const distroless = unknownCapability("posix");
  distroless.userland = "unknown";
  distroless.proc = false;
  distroless.absent = ["ss", "netstat", "lsof", "cat"];
  assert.equal(resolve("listening-sockets", distroless).length, 0);
  const said = exhausted("listening-sockets", distroless);
  assert.ok(said.includes("FACT about the asset"));
  assert.ok(said.includes("/proc absent"));
  assert.ok(said.includes("Park the hypothesis"));
});

test("every resolution has an id, a dialect and a parser", () => {
  // A table nobody can trace is a table that drifts.
  const ids = new Set<string>();
  for (const [intent, rs] of Object.entries(VOCABULARY)) {
    assert.ok(rs.length >= 2, `${intent} has one resolution, which is a table of one`);
    for (const r of rs) {
      assert.equal(r.id.startsWith(`${intent}/`), true, r.id);
      assert.equal(ids.has(r.id), false, `duplicate ${r.id}`);
      ids.add(r.id);
      assert.ok(r.quality >= 1 && r.quality <= 5, r.id);
      assert.equal(typeof r.parse, "function", r.id);
      assert.equal(byId(r.id), r);
    }
  }
});
