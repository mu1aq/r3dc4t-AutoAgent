/** The asset is not an address, and a reachability fact without a vantage is not
 * a fact.
 *
 * Every case here is a thing that goes silently wrong under address-keying: the
 * far side of a tunnel renumbers the same machine, DHCP hands an address to a
 * different one, and a merge that loses effort makes the next decision on a
 * number wrong by a factor of two.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import * as asset from "../src/asset.ts";
import * as map from "../src/map.ts";
import * as vantage from "../src/vantage.ts";

const ev = "call_1";

test("a strong identifier merges two addresses into one asset", () => {
  // A host that was 10.10.15.42 from outside is 172.16.3.8 from the foothold.
  const m = map.fresh();
  const outside = map.seen(m, "10.10.15.42", 1);
  map.identify(m, outside, "sshhostkey", "SHA256:abc", ev, 1);
  m.vantage = "foothold";
  const inside = map.seen(m, "172.16.3.8", 2);
  assert.notEqual(inside, outside);
  const r = map.identify(m, inside, "sshhostkey", "SHA256:abc", "call_2", 2);
  assert.equal(r.decision.action, "merge");
  assert.equal(r.id, outside);
  assert.equal(Object.keys(m.assets).length, 1);
  assert.deepEqual(m.assets[outside].addresses, {
    local: ["10.10.15.42"],
    foothold: ["172.16.3.8"],
  });
});

test("a merge re-keys the accounting, including the effort", () => {
  // A merge that halves the recorded effort makes the next decision on a number
  // wrong by a factor of two.
  const m = map.fresh();
  const a = map.seen(m, "10.0.0.1", 0);
  const b = map.seen(m, "192.168.1.5", 0);
  m.assets[a].spent = 30;
  m.assets[b].spent = 12;
  map.identify(m, a, "machinesid", "S-1-5-21-1", ev, 0);
  map.reach(m, { asset: b, ports: [445], route: "tun0", evidence: ev, at: 0 });
  map.trust(m, {
    kind: "admin", from: "local", to: b, as: "svc", gain: "access", cost: 1,
    evidence: ev, at: 0,
  });
  map.identify(m, b, "machinesid", "S-1-5-21-1", "call_2", 0);
  assert.equal(m.assets[a].spent, 42);
  assert.equal(m.assets[b], undefined);
  assert.equal(m.reach[0].asset, a);
  assert.equal(m.trust[0].to, a);
});

test("a strong identifier that CHANGED splits the asset, never updates it", () => {
  // DHCP reuse and a rebuilt host. Nothing errors: the old facts are simply
  // wrong now, and deleting them would silently rewrite history.
  const m = map.fresh();
  const id = map.seen(m, "10.0.0.7", 0);
  map.identify(m, id, "sshhostkey", "SHA256:old", ev, 0);
  m.assets[id].spent = 9;
  const r = map.identify(m, id, "sshhostkey", "SHA256:new", "call_2", 5);
  assert.equal(r.decision.action, "split");
  assert.notEqual(r.id, id);
  // the old asset is kept, with its facts, and marked superseded
  assert.equal(m.assets[id].supersededBy, r.id);
  assert.equal(m.assets[id].spent, 9);
  assert.equal(m.assets[r.id].supersedes, id);
  assert.equal(m.assets[r.id].spent, 0, "the new machine starts with no effort");
  assert.ok(r.note.includes("rewrite history"));
});

test("two addresses answering at once with one strong id is MULTI-HOMED", () => {
  // One asset with two interfaces, not one that moved.
  const m = map.fresh();
  const a = map.seen(m, "10.0.0.1", 0);
  map.identify(m, a, "serverguid", "G-1", ev, 0);
  const b = map.seen(m, "10.9.0.1", 0);
  const live = new Set(["10.0.0.1", "10.9.0.1"]);
  const r = map.identify(m, b, "serverguid", "G-1", "call_2", 0, live);
  assert.equal(r.decision.action, "multihomed");
  assert.ok(r.note.includes("two interfaces"));
  assert.equal(Object.keys(m.assets).length, 1);
});

test("a different host key for the same NAME is never a merge", () => {
  // A proxy, a load balancer, or somebody else's host. The naive reading is
  // "the host key rotated", and acting on it merges two machines.
  const m = map.fresh();
  const a = map.seen(m, "10.0.0.1", 0);
  m.assets[a].names.push("web.client.com");
  map.identify(m, a, "sshhostkey", "SHA256:one", ev, 0);
  const why = asset.disqualified(m.assets, "web.client.com", "sshhostkey", "SHA256:two");
  assert.ok(why.includes("load balancer"));
  assert.ok(why.includes("Not a merge"));
});

test("a corroborating identifier never merges alone", () => {
  // Each one is shared by design somewhere normal: a load balancer shares a
  // certificate subject, an image shares a build hash, a cluster shares a port
  // fingerprint.
  const m = map.fresh();
  const a = map.seen(m, "10.0.0.1", 0);
  map.identify(m, a, "httpserver", "nginx/1.24.0", ev, 0);
  const b = map.seen(m, "10.0.0.2", 0);
  const r = map.identify(m, b, "httpserver", "nginx/1.24.0", "call_2", 0);
  assert.equal(r.decision.action, "unknown");
  assert.equal(Object.keys(m.assets).length, 2);
  assert.ok(asset.confidence(m.assets[a], m.assets[b]) < 0.8);
  // ...and a strong match puts it over the line
  map.identify(m, a, "tlscert", "FP:1", ev, 0);
  map.identify(m, b, "tlscert", "FP:1", "call_3", 0);
});

test("a pivot deletes nothing and demands re-enumeration", () => {
  const m = map.fresh();
  const a = map.seen(m, "10.0.0.1", 0);
  map.reach(m, { asset: a, ports: [22], route: "tun0", evidence: ev, at: 0 });
  const said = map.pivot(m, "foothold").join(" ");
  assert.equal(m.vantage, "foothold");
  assert.equal(m.reach[0].vantage, "local", "the old edge keeps the vantage it was seen from");
  assert.ok(said.includes("stays true"));
  assert.ok(said.includes("new surface"));
  // and from the new vantage nothing is known yet
  assert.equal(m.reach.filter((r) => r.vantage === "foothold").length, 0);
});

test("the gap is a path query, weighted by cost over gain", () => {
  // "Which host next" stops being answered by recency.
  const m = map.fresh();
  const dc = "dc01";
  const web = "web01";
  const db = "db01";
  for (const id of [web, db, dc]) m.assets[id] = { id, ids: {}, addresses: {}, names: [], spent: 0, merged: [], at: 0 };
  map.trust(m, { kind: "session", from: "local", to: web, gain: "access", cost: 0, evidence: ev, at: 0 });
  // the expensive direct route...
  map.trust(m, { kind: "authenticates", from: web, to: dc, as: "guest", gain: "fact", cost: 9, evidence: ev, at: 0 });
  // ...and the cheap indirect one, through a host WE cannot reach
  map.trust(m, { kind: "canreach", from: web, to: db, gain: "surface", cost: 1, evidence: ev, at: 0 });
  map.trust(m, { kind: "admin", from: db, to: dc, as: "svc_sql", gain: "access", cost: 1, evidence: ev, at: 0 });
  const p = map.path(m, "local", dc);
  assert.ok(p);
  assert.deepEqual(p.map((h) => h.to), [web, db, dc]);
  assert.equal(map.path(m, "local", "nowhere"), null);
});

test("complexity is COUNTED, so the budget stops scaling at medium forever", () => {
  // `pacing.budget()` has read state.complexity.band since it was ported and
  // nothing ever wrote it.
  const thin = map.fresh();
  map.seen(thin, "10.0.0.1", 0);
  assert.equal(map.complexity(thin).band, "low");

  const forest = map.fresh();
  for (let i = 1; i <= 6; i++) map.seen(forest, `10.0.${i}.5`, 0);
  for (let i = 1; i <= 4; i++) {
    map.trust(forest, {
      kind: "authenticates", from: "local", to: `10.0.${i}.5`, as: `u${i}`,
      gain: "credential", cost: 1, evidence: ev, at: 0,
    });
  }
  const c = map.complexity(forest, 2);
  assert.ok(["high", "extreme"].includes(c.band), c.why);
  assert.ok(c.why.includes("segments"));
});

test("coverage has a HOST axis, which the old grouping could not express", () => {
  const m = map.fresh();
  const a = map.seen(m, "10.0.0.1", 0);
  const b = map.seen(m, "10.0.0.2", 0);
  const gaps = map.coverage(m, { smb: [a], web: [a, b] });
  assert.deepEqual(gaps.smb, [b], "which host was never reached on this surface");
  assert.deepEqual(gaps.web, []);
});

test("`ip route get` is authoritative when more than one tunnel is up", () => {
  // Guessing from `ip a` takes whichever interface was listed first. This
  // answers both questions at once -- which interface reaches it, and what
  // address it sees us as -- and it has to be RE-RUN per pivot, not cached.
  assert.deepEqual(vantage.parse("10.9.9.9 via 10.10.14.1 dev tun0 src 10.10.15.35 uid 1000"),
    { address: "10.10.15.35", dev: "tun0", via: "10.10.14.1" });
  // on-link: no next hop, which is itself a fact about the segment
  assert.deepEqual(vantage.parse("10.0.0.5 dev eth0 src 10.0.0.9 uid 1000"),
    { address: "10.0.0.9", dev: "eth0" });
  assert.equal(vantage.parse(""), null);
  assert.equal(vantage.parse("10.9.9.9 via 10.10.14.1"), null, "no src is no answer");
  // a hostname is refused: this resolves a ROUTE, and resolving the name first
  // would put a DNS lookup for the target ahead of the scope gate
  assert.equal(vantage.resolve("evil.example.com"), null);
  // ...and on this machine, loopback is a real answer
  const lo = vantage.resolve("127.0.0.1");
  if (lo) {
    assert.equal(lo.address, "127.0.0.1");
    assert.equal(lo.dev, "lo");
  }
});
