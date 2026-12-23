/** Cloud, where there is no host.
 *
 * The item that matters most: an engagement scoped to one AWS account could not
 * SAY so, and a command against the wrong account looks identical to one against
 * the right account — with no error to notice afterwards. That is the same hole
 * the host scope closed, one level up, and the blast radius is somebody's whole
 * tenancy rather than one machine.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outcome, surfaces } from "../src/classify.ts";
import * as cloud from "../src/cloud.ts";
import { load as loadConfig } from "../src/config.ts";
import { decide } from "../src/decide.ts";
import { pace } from "../src/pacing.ts";
import { Scope } from "../src/scope.ts";
import { fresh } from "../src/state.ts";
import { ALLOW, BLOCK, WARN } from "../src/verdicts.ts";

const cfg = loadConfig(".");
const scoped = new cloud.CloudScope(
  [{ provider: "aws", account: "123456789012", region: "*" },
   { provider: "aws", prefix: "arn:aws:s3:::client-" }],
  [{ provider: "aws", account: "999999999999" }],
);

const ctx = (over: any = {}) => ({
  cfg, state: fresh(), scope: new Scope(["10.9.9.9"]),
  cloudScope: scoped,
  rundir: mkdtempSync(join(tmpdir(), "redcat-cl-")), root: "/repo", authorized: true,
  ...over,
});

test("the scope can name an ACCOUNT, and an unnamed tenancy is blocked", () => {
  const c = ctx();
  assert.equal(
    decide("bash", "aws sts get-caller-identity --account-id 123456789012", {}, c)[0], ALLOW);
  assert.equal(decide("bash", "aws s3 ls --account-id 999999999999", {}, c)[0], BLOCK);
  assert.equal(decide("bash", "aws s3 ls --account-id 210987654321", {}, c)[0], BLOCK);
  // The dangerous one: no account named at all. An ambient credential decides it
  // silently, and there is no error to notice afterwards.
  const [v, m] = decide("bash", "aws ec2 describe-instances", {}, c);
  assert.equal(v, BLOCK);
  assert.ok(m.includes("CANNOT BE VERIFIED"));
  assert.ok(m.includes("looks exactly like one that acts on the right one"));
  // ...and a host command is untouched by this gate
  assert.equal(decide("bash", "nmap 10.9.9.9", {}, c)[0], ALLOW);
  // with no cloud scope declared the host scope governs alone
  assert.equal(
    decide("bash", "aws ec2 describe-instances", {}, ctx({ cloudScope: new cloud.CloudScope() }))[0],
    ALLOW);
});

test("a --profile is not an account, and an S3 ARN names none", () => {
  // Two false readings, each of which would block a correctly scoped command: a
  // profile is a LOCAL alias whose account is in a file this gate cannot read,
  // and an S3 ARN has an empty account field by design.
  assert.deepEqual(cloud.accountsIn("aws s3 ls --profile client").accounts, []);
  assert.ok(cloud.accountsIn("aws s3 ls --profile client").why[0].includes("local credential alias"));
  // the prefix is in the allow list precisely so that resource can be named
  assert.equal(scoped.checkCommand("aws s3 ls arn:aws:s3:::client-backups").verdict, "allow");
  assert.equal(scoped.checkCommand("aws s3 ls arn:aws:s3:::someone-else").verdict, "unverifiable");
  // and a deny prefix still wins
  const denied = new cloud.CloudScope([], [{ provider: "aws", prefix: "arn:aws:s3:::client-prod" }]);
  assert.equal(denied.checkCommand("aws s3 rb arn:aws:s3:::client-prod-db").verdict, "deny");
});

test("an ARN carries the account, and a role to assume names the one it is in", () => {
  // Not the account the current credential belongs to: the one the call will act
  // against.
  const a = cloud.parseArn("arn:aws:iam::123456789012:role/deploy");
  assert.equal(a?.account, "123456789012");
  assert.equal(a?.service, "iam");
  assert.equal(a?.resource, "role/deploy");
  assert.equal(cloud.parseArn("not-an-arn"), null);
  assert.deepEqual(
    cloud.accountsIn("aws sts assume-role --role-arn arn:aws:iam::210987654321:role/x").accounts,
    ["210987654321"]);
});

test("get-caller-identity is this world's `id`", () => {
  // A credential whose principal is unknown is a credential whose blast radius is
  // unknown, and the strong identifiers from the host world identify nothing here.
  const aws = cloud.readCallerIdentity("aws", JSON.stringify({
    UserId: "AROA:x", Account: "123456789012",
    Arn: "arn:aws:sts::123456789012:assumed-role/deploy/i-07",
  }));
  assert.equal(aws?.account, "123456789012");
  assert.equal(aws?.kind, "assumed-role");
  const gcp = cloud.readCallerIdentity("gcp", "svc-build@my-proj.iam.gserviceaccount.com");
  assert.equal(gcp?.account, "my-proj");
  assert.equal(gcp?.kind, "service-account");
  const az = cloud.readCallerIdentity("azure", JSON.stringify({
    objectId: "11111111-2222-3333-4444-555555555555",
    tenantId: "99999999-8888-7777-6666-555555555555",
    userPrincipalName: "a@b.com",
  }));
  assert.equal(az?.kind, "user");
  assert.equal(cloud.readCallerIdentity("aws", "nothing useful"), null);
});

test("role assumption is a vantage change with no route to read", () => {
  // `ip route get` has nothing to read here, so the derived-scope mechanism that
  // discloses a network pivot does not apply. What the client is owed is the
  // chain, which is what their own trail will show.
  assert.equal(
    cloud.assumption("aws sts assume-role --role-arn arn:aws:iam::1:role/x --role-session-name s")?.how,
    "sts:AssumeRole");
  assert.equal(cloud.assumption("az login --identity")?.how, "azure managed identity");
  assert.equal(cloud.assumption("kubectl get pods --as system:serviceaccount:kube-system:x")?.how,
    "k8s user impersonation");
  assert.equal(cloud.assumption("aws s3 ls"), null);
});

test("the cost dimension sees what the burst counter cannot", () => {
  // The burst counter measures REQUESTS. A log scan is billed per BYTE, so "we
  // enumerated thoroughly" can arrive as an invoice.
  assert.equal(cloud.cost("aws s3 ls").weight, 0);
  assert.ok(cloud.cost("aws logs start-query --log-group-name x").weight >= 20);
  assert.ok(cloud.cost("aws athena start-query-execution").weight >= 50);
  assert.ok(cloud.cost("aws ce get-cost-and-usage").why[0].includes("per request"));

  const px = { root: ".", rundir: mkdtempSync(join(tmpdir(), "redcat-cost-")) };
  const st = fresh();
  st.cloud_spend = 390;
  const [v, m] = pace("bash", "aws athena start-query-execution", cfg, st, cfg.guard,
    cfg.safety, px);
  assert.equal(v, BLOCK);
  assert.ok(m.includes("client's money"));
  // ...and halfway there it warns rather than blocks
  const warm = fresh();
  warm.cloud_spend = 210;
  assert.equal(
    pace("bash", "aws logs filter-log-events", cfg, warm, cfg.guard, cfg.safety, px)[0], WARN);
  // a command that bills nothing is never braked by it
  assert.equal(pace("bash", "aws s3 ls", cfg, st, cfg.guard, cfg.safety, px)[0], ALLOW);
});

test("cloud evidence is classified, and an expired token is not a refusal", () => {
  // Every API answer fell through to the fallback: get-caller-identity returning
  // an ARN -- this world's host-identified -- read as "a command exited 0".
  const cls = (t: string) => outcome(t, 0, ".", "bash");
  assert.deepEqual(cls('{"Arn": "arn:aws:sts::123456789012:assumed-role/x/i-1"}'),
    ["conclusive_success", "cloud-identity"]);
  assert.deepEqual(cls('{"Contents": [{"Key": "backup.sql"}]}'),
    ["conclusive_success", "cloud-listed"]);
  assert.deepEqual(cls('{"evalDecision": "allowed"}'),
    ["conclusive_success", "cloud-permission"]);
  assert.deepEqual(
    cls("An error occurred (AccessDenied) when calling ListBuckets: User: " +
      "arn:aws:iam::1:user/x is not authorized to perform: s3:ListAllMyBuckets"),
    ["conclusive_failure", "refused-by-mechanism"]);
  // A CREDENTIAL that stopped working is not the mechanism refusing us. The
  // agent would otherwise walk a path that stopped existing and blame the target.
  assert.deepEqual(
    cls("ExpiredToken: The security token included in the request is expired"),
    ["inconclusive", "credential-expired"]);
  assert.deepEqual(cls("AADSTS700024: Client assertion is not within its valid time range"),
    ["inconclusive", "credential-expired"]);
});

test("one label for a whole provider is the `other` problem one level up", () => {
  // "We tested the cloud" is not a coverage claim, and IAM and object storage are
  // not the same surface in any sense a client would recognise.
  const has = (cmd: string, label: string) => surfaces(cmd, ".", "bash").includes(label);
  assert.ok(has("aws sts get-caller-identity", "cloudiam"));
  assert.ok(has("kubectl auth can-i --list", "cloudiam"));
  assert.ok(has("aws s3api list-objects-v2 --bucket x", "cloudstore"));
  assert.ok(has("gsutil ls", "cloudstore"));
  assert.ok(has("aws ec2 describe-instances", "cloudcompute"));
  assert.ok(has("aws lambda get-function --function-name x", "cloudfn"));
  assert.ok(has("az keyvault secret show", "cloudsecret"));
  assert.ok(has("aws logs filter-log-events --log-group x", "cloudlog"));
  // the metadata endpoint is compute AND an SSRF target, which is how it is
  // usually reached
  const meta = surfaces("curl http://169.254.169.254/latest/meta-data/", ".", "bash");
  assert.ok(meta.includes("cloudcompute") && meta.includes("ssrf"), meta.join(","));
});

test("attribution comes free, and the report cites the trail", () => {
  // Every API call lands in the client's own log with a source address and a user
  // agent. That is the egress requirement satisfied by the platform, and their
  // log is better evidence of what we did than our account of it.
  const a = cloud.attribution("aws", { start: "2026-12-23T00:00:00Z", end: "2026-12-30T00:00:00Z" });
  assert.ok(a.includes("CloudTrail"));
  assert.ok(a.includes("2026-12-23"));
  assert.ok(a.includes("cites that trail rather than claiming the traffic"));
  assert.ok(cloud.attribution("gcp", {}).includes("Data Access is opt-in"));
});
