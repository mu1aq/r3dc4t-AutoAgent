/** Egress, which is also the evidence substrate.
 *
 * The item that matters most is not the OPSEC one: it is that `src/scope.ts`
 * reads the TEXT of a command, so a name that resolves somewhere else when the
 * socket opens is invisible to it. Checking the address at DIAL TIME is a
 * correctness fix to the control this harness relies on most.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { createServer } from "node:http";
import * as egress from "../src/egress.ts";
import * as proxy from "../src/proxy.ts";

const policy = (over: Partial<egress.Policy> = {}): egress.Policy =>
  ({ ...egress.emptyPolicy(), ...over });

test("the never-list applies whatever the allow list says", () => {
  // ARTEX's own SECURITY.md records what happens without one: "when a task has no
  // allow-list, there is no allow rule to apply" -- everything permitted by the
  // ABSENCE of a rule. And the metadata endpoint is the sharpest: one request to
  // 169.254.169.254 returns the credentials of the machine the HARNESS runs on.
  const p = policy({ allow: ["169.254.169.254", "127.0.0.1", "10.0.0.0/8"] });
  assert.equal(egress.decideAddress(p, "169.254.169.254").verdict, "never");
  assert.ok(egress.decideAddress(p, "169.254.169.254").why.includes("THIS machine's credentials"));
  assert.equal(egress.decideAddress(p, "127.0.0.1").verdict, "never");
  // ...and a private range the engagement names is fine, because that is the
  // client's own network
  assert.equal(egress.decideAddress(p, "10.9.9.9").verdict, "allow");
});

test("deny is evaluated BEFORE allow", () => {
  const p = policy({ allow: ["10.0.0.0/8"], deny: ["10.0.0.5"] });
  assert.equal(egress.decideAddress(p, "10.0.0.5").verdict, "deny");
  assert.equal(egress.decideAddress(p, "10.0.0.6").verdict, "allow");
  // and a derived range is allowed AND says it was derived, because the report
  // discloses those rather than hiding them
  const d = policy({ derived: ["172.16.3.0/24"] });
  const v = egress.decideAddress(d, "172.16.3.8");
  assert.equal(v.verdict, "allow");
  assert.ok(v.why.includes("DERIVED"));
  assert.ok(v.why.includes("disclosed"));
});

test("EVERY address a name resolves to is checked, not the first", () => {
  // A name with four A records reaches any of them, and a gate that checks one
  // has checked a quarter of the destination.
  const p = policy({ allow: ["10.0.0.0/8"] });
  assert.equal(egress.checkResolution(p, {
    name: "api.client.com", addresses: ["10.0.0.5", "10.0.0.6"],
  }).verdict, "allow");
  const mixed = egress.checkResolution(p, {
    name: "api.client.com", addresses: ["10.0.0.5", "203.0.113.9"],
  });
  assert.equal(mixed.verdict, "unknown");
  assert.ok(mixed.why.includes("the socket goes to an ADDRESS"));
  // one of them on the never-list poisons the whole name
  assert.equal(egress.checkResolution(p, {
    name: "meta.client.com", addresses: ["10.0.0.5", "169.254.169.254"],
  }).verdict, "never");
  assert.equal(egress.checkResolution(p, { name: "x", addresses: [] }).verdict, "unknown");
});

test("a tool that cannot honour the declared way out is BLOCKED, not warned", () => {
  // An OPSEC failure cannot be undone after the packet: there is no version of
  // "we will be more careful next time" that removes the source address from the
  // client's logs.
  const e: egress.Egress = { route: "proxy", via: "http://127.0.0.1:8080", allowUnproxied: false };
  const syn = egress.checkCommand(e, "nmap -sS -p- 10.9.9.9");
  assert.equal(syn.ok, false);
  assert.ok(syn.why.includes("never traverses a TCP proxy"));
  assert.equal(egress.checkCommand(e, "masscan -p80 10.0.0.0/8").ok, false);
  assert.equal(egress.checkCommand(e, "ping -c1 10.9.9.9").ok, false);
  // a form that CAN be proxied, and is told how
  const plain = egress.checkCommand(e, "curl http://10.9.9.9/");
  assert.equal(plain.ok, false, "it does not name the way out");
  assert.ok(plain.how?.includes("-x http://127.0.0.1:8080"));
  // ...and once it does
  assert.equal(egress.checkCommand(e, "curl -x http://127.0.0.1:8080 http://10.9.9.9/").ok, true);
  assert.equal(egress.checkCommand(e, "proxychains4 evil-winrm -i 10.9.9.9").ok, true);
  // with unproxied traffic permitted it runs, and the report says which steps did
  const lax: egress.Egress = { ...e, allowUnproxied: true };
  const r = egress.checkCommand(lax, "curl http://10.9.9.9/");
  assert.equal(r.ok, true);
  assert.ok(r.why.includes("the report will"));
  // direct egress checks nothing, and says so honestly
  assert.ok(egress.checkCommand({ route: "direct", via: "", allowUnproxied: true }, "nmap -sS x").ok);
});

test("the source identity is a CHOICE, written down rather than remembered", () => {
  const loud = egress.describeIdentity({
    scanTechnique: "syn", timing: "-T4", sourcePort: 53, userAgent: "Mozilla/5.0",
  });
  const joined = loud.join("\n");
  assert.ok(joined.includes("signature an IDS is most likely to have a rule for"));
  assert.ok(joined.includes("EVASION"),
    "a source port chosen to look like a service is evasion, which an authorised test should not do unasked");
  assert.ok(joined.includes("indistinguishable from a real user"));
  const honest = egress.describeIdentity({
    scanTechnique: "connect", timing: "-T2", userAgent: "redcat-research/6",
  }).join("\n");
  assert.ok(honest.includes("CAN be proxied"));
  assert.ok(honest.includes("lets the client find our traffic in their logs"));
});

test("the report states the path, so the client can check it", () => {
  assert.ok(egress.forReport({ route: "direct", via: "", allowUnproxied: true }, 0, 0)
    .includes("the source address in your logs is ours"));
  const via = egress.forReport(
    { route: "redirector", via: "198.51.100.7", allowUnproxied: true }, 3, 40);
  assert.ok(via.includes("40 request(s) went through it"));
  assert.ok(via.includes("3 went DIRECT"));
  assert.ok(via.includes("a path you can verify is worth more than a path we assert"));
});

test("the proxy refuses at dial time and records the refusal as evidence", async () => {
  // One process, two jobs: the place that decides whether a packet may leave is
  // the place that sees the packet.
  const dir = mkdtempSync(join(tmpdir(), "redcat-eg-"));
  mkdirSync(join(dir, "findings"), { recursive: true });
  const p = await proxy.start({ rundir: dir, policy: policy() });
  const ask = (line: string) => new Promise<string>((res) => {
    const s = connect(p.port, "127.0.0.1", () => s.write(line));
    let b = "";
    s.on("data", (d) => { b += d; });
    s.on("close", () => res(b));
    setTimeout(() => { s.destroy(); res(b); }, 1500).unref();
  });
  const out = await ask("GET http://10.9.9.9/ HTTP/1.1\r\nHost: 10.9.9.9\r\n\r\n");
  assert.ok(out.startsWith("HTTP/1.1 403"), out.slice(0, 40));
  // 403 rather than a silent drop: a tool that gets no answer RETRIES, and a
  // retry loop looks like a slow destination rather than a forbidden one.
  assert.ok(out.includes("redcat egress"));
  assert.equal(p.exchanges.length, 1);
  assert.ok(p.exchanges[0].blocked?.includes("no allow list"));
  const files = readdirSync(join(dir, "findings", "exchanges"));
  assert.equal(files.length, 1, "the refusal is evidence too");
  const body = readFileSync(join(dir, "findings", "exchanges", files[0]), "utf8");
  assert.ok(body.includes("BLOCKED:"));
  assert.ok(body.includes("GET http://10.9.9.9/"), "the request is captured verbatim");
  await p.close();
});

test("the proxy forwards an allowed destination and captures the exchange", async () => {
  // The evidence half. A finding cites a captured request and response rather
  // than an event id, and a snapshot survives retention pruning.
  const dir = mkdtempSync(join(tmpdir(), "redcat-eg2-"));
  mkdirSync(join(dir, "findings"), { recursive: true });
  const up = createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`you asked for ${req.url}\n`);
  });
  // Not loopback: loopback is on the never-list, deliberately and permanently.
  // And not 100.64/8 either, which is carrier-grade NAT and is ALSO on that list
  // -- a tailscale address is the first non-internal interface on some machines,
  // and picking it would have the test assert that the never-list is broken.
  const { networkInterfaces } = await import("node:os");
  const lan = Object.values(networkInterfaces()).flat()
    .filter((i): i is NonNullable<typeof i> => Boolean(i) && i.family === "IPv4" && !i.internal)
    .map((i) => i.address)
    .find((a) => /^(10|192\.168)\.|^172\.(1[6-9]|2\d|3[01])\./.test(a));
  if (!lan) {
    up.close();
    return; // no non-loopback address on this machine
  }
  await new Promise<void>((r) => up.listen(0, lan, () => r()));
  const upPort = (up.address() as any).port;
  const p = await proxy.start({ rundir: dir, policy: policy({ allow: [`${lan}/32`] }) });
  const out = await new Promise<string>((res) => {
    const s = connect(p.port, "127.0.0.1", () =>
      s.write(`GET http://${lan}:${upPort}/proof HTTP/1.1\r\nHost: ${lan}\r\n\r\n`));
    let b = "";
    s.on("data", (d) => { b += d; });
    setTimeout(() => { s.destroy(); res(b); }, 1500).unref();
  });
  assert.ok(out.includes("200 OK"), out.slice(0, 60));
  // ORIGIN form, not absolute: a proxy rewrites the request-target, and without
  // it the captured evidence does not look like what the target received.
  assert.ok(out.includes("you asked for /proof"), out.slice(-80));
  await new Promise((r) => setTimeout(r, 150));
  // Recorded when the EVIDENCE exists, not when the socket closes: with
  // keep-alive the upstream never ends, and the first version of this recorded
  // nothing at all while forwarding correctly.
  assert.equal(p.exchanges.length, 1);
  assert.equal(p.exchanges[0].blocked, undefined);
  assert.equal(p.exchanges[0].status, 200);
  const files = readdirSync(join(dir, "findings", "exchanges"));
  const body = readFileSync(join(dir, "findings", "exchanges", files[0]), "utf8");
  assert.ok(body.includes("--- request ---"));
  assert.ok(body.includes("you asked for /proof"), "the response is captured verbatim");
  assert.ok(body.includes(`GET /proof HTTP/1.1`),
    "the request is captured as the TARGET received it, in origin form");
  assert.ok(/^Host: /m.test(body), "and with the Host header a proxy must add");
  await p.close();
  // The upstream holds a keep-alive socket to the proxy, so `close()` alone
  // waits forever -- the same defect the proxy's own close had.
  up.closeAllConnections?.();
  await new Promise<void>((r) => up.close(() => r()));
});
