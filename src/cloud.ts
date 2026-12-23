/** Cloud, where there is no host.
 *
 * Four of the asset-map's assumptions do not EXTEND to cloud, they break:
 *
 *   SCOPE KNOWS HOSTS AND CIDRS. An engagement scoped to one AWS account cannot
 *   say so, and a command against the wrong account looks identical to one
 *   against the right account. That is the same hole the host scope closed, one
 *   level up, and it is the most important item in this file.
 *
 *   THE STRONG IDENTIFIERS IDENTIFY NOTHING HERE. An SSH host key and a machine
 *   SID are facts about a machine, and there is no machine. The asset is a
 *   PRINCIPAL and a RESOURCE, named by ARN, resource id, or tenant plus
 *   subscription plus object id. `aws sts get-caller-identity` is this world's
 *   `id`.
 *
 *   A PIVOT LEAVES NO ROUTE. Role assumption is a vantage change whose vantage is
 *   a CREDENTIAL: sts:AssumeRole, `az login --identity`, workload identity
 *   federation. `ip route get` has nothing to read, so the derived-scope
 *   mechanism does not apply and this file carries a different one.
 *
 *   REACHABILITY IS PERMISSION. "Principal P may call action A on resource R" is
 *   what an IAM enumeration produces, and the most valuable edge is the same one
 *   as on a network: this principal can reach something we cannot.
 *
 * And one thing cloud gives for free that a network does not: ATTRIBUTION. Every
 * API call lands in CloudTrail, the Activity Log or Cloud Audit Logs with a source
 * address and a user agent. That is the egress requirement satisfied by the
 * platform, and the report should cite the trail rather than claim the traffic.
 */

export const PROVIDERS = ["aws", "azure", "gcp", "k8s"] as const;
export type Provider = (typeof PROVIDERS)[number];

// ── scope that can name an account ──────────────────────────────────────────

/** What a cloud scope entry can name. Each is a containment test, never a
 * string comparison: an ARN prefix contains every ARN under it the way a CIDR
 * contains every address in it, and that is the whole analogy. */
export interface CloudScopeEntry {
  provider: Provider;
  /** AWS account id, Azure subscription id, GCP project id, cluster name */
  account?: string;
  /** a region, or `*` */
  region?: string;
  /** an ARN or resource-id PREFIX. `arn:aws:s3:::client-` covers every bucket
   * whose name starts that way. */
  prefix?: string;
  /** k8s namespace */
  namespace?: string;
}

/** An ARN, decomposed. `arn:partition:service:region:account:resource`. */
export interface Arn {
  partition: string;
  service: string;
  region: string;
  account: string;
  resource: string;
}

export function parseArn(text: string): Arn | null {
  const p = String(text ?? "").split(":");
  if (p.length < 6 || p[0] !== "arn") return null;
  return {
    partition: p[1], service: p[2], region: p[3], account: p[4],
    resource: p.slice(5).join(":"),
  };
}

/** Every account, subscription, project or cluster a command names.
 *
 * Read from the command TEXT, the same way `scope.extract` reads hosts, and with
 * the same limit: a value resolved at run time is invisible here. The answer to
 * that is the same as on the host side -- `unverifiable` blocks -- which is why
 * this returns what it FOUND and what it could not read, separately.
 */
export function accountsIn(command: string): { accounts: string[]; why: string[] } {
  const cmd = command ?? "";
  const accounts: string[] = [];
  const why: string[] = [];
  const add = (a: string) => {
    const v = a.trim();
    if (v && !accounts.includes(v)) accounts.push(v);
  };

  for (const m of cmd.matchAll(/\barn:[a-z0-9-]*:[a-z0-9-]*:[a-z0-9-]*:(\d{12}|[\w-]*):/gi)) {
    if (m[1]) add(m[1]);
  }
  // Explicit flags, which is how an operator names one on purpose. `--profile` is
  // NOT one of them: a profile is a LOCAL alias for a credential, and which
  // account that credential belongs to is in a file this gate cannot read. A
  // profile named "client" is not an account named "client", and treating it as
  // one blocks a correctly scoped command while permitting nothing extra.
  for (const m of cmd.matchAll(
    /--(?:account-id|subscription|project|cluster)[=\s]+(['"]?)([\w.:-]+)\1/gi,
  )) add(m[2]);
  for (const m of cmd.matchAll(/\bgcloud\s+(?:--project[=\s]+)?(['"]?)([a-z][\w-]{4,})\1/gi)) {
    if (/--project/.test(m[0])) add(m[2]);
  }
  // A role to assume names the account it is in, and that is the account the
  // call will act against -- not the one the current credential belongs to.
  for (const m of cmd.matchAll(/--role-arn[=\s]+(['"]?)(arn:[^\s'"]+)\1/gi)) {
    const a = parseArn(m[2]);
    if (a?.account) add(a.account);
  }
  // The dangerous shapes: an account that comes from somewhere this cannot read.
  if (/--profile[=\s]+\$|AWS_PROFILE=\$|--subscription[=\s]+\$|--project[=\s]+\$/.test(cmd)) {
    why.push("the account comes from a variable, so which tenancy this acts on " +
      "cannot be read from the command");
  } else if (/--profile[=\s]/.test(cmd)) {
    why.push("a --profile names a local credential alias, and which account that " +
      "credential belongs to is in a file this gate cannot read. Name the account " +
      "as well.");
  }
  if (/\b(aws|az|gcloud)\b/i.test(cmd) && accounts.length === 0 && why.length === 0) {
    why.push("no account, subscription or project is named, so this acts on " +
      "whatever the ambient credential points at — which is not a thing the gate " +
      "can check");
  }
  return { accounts, why };
}

export type CloudVerdict = "allow" | "deny" | "unknown" | "unverifiable" | "untargeted";

export class CloudScope {
  entries: CloudScopeEntry[];
  deny: CloudScopeEntry[];

  constructor(entries: CloudScopeEntry[] = [], deny: CloudScopeEntry[] = []) {
    this.entries = entries;
    this.deny = deny;
  }

  static fromEngagement(eng: any): CloudScope {
    const c = eng?.scope?.cloud ?? {};
    const read = (xs: any): CloudScopeEntry[] =>
      (Array.isArray(xs) ? xs : []).map((e: any) => ({
        provider: String(e.provider ?? "aws") as Provider,
        account: e.account ? String(e.account) : undefined,
        region: e.region ? String(e.region) : undefined,
        prefix: e.prefix ? String(e.prefix) : undefined,
        namespace: e.namespace ? String(e.namespace) : undefined,
      }));
    return new CloudScope(read(c.allow), read(c.deny));
  }

  private covers(e: CloudScopeEntry, account: string, arn: Arn | null): boolean {
    if (e.account && e.account !== account) return false;
    if (e.region && arn && arn.region && e.region !== "*" && arn.region !== e.region) {
      return false;
    }
    if (e.prefix && !(arn && `arn:${arn.partition}:${arn.service}:${arn.region}:` +
      `${arn.account}:${arn.resource}`.startsWith(e.prefix))) return false;
    return true;
  }

  /** Is this account in scope? Deny wins, as it does on the host side. */
  verdict(account: string, arn: Arn | null = null): "allow" | "deny" | "unknown" {
    for (const e of this.deny) if (this.covers(e, account, arn)) return "deny";
    for (const e of this.entries) if (this.covers(e, account, arn)) return "allow";
    return "unknown";
  }

  /** The command's tenancy, checked.
   *
   * `unverifiable` BLOCKS and that is deliberate: permitting a cloud call whose
   * account cannot be read is exactly the hole `nmap -iL hosts.txt` was on the
   * host side, and here the blast radius is somebody's account rather than one
   * machine.
   */
  checkCommand(command: string): { verdict: CloudVerdict; offenders: string[] } {
    if (this.entries.length === 0 && this.deny.length === 0) {
      // No cloud scope declared. The host scope governs, and a cloud command with
      // no cloud scope is not something this class has an opinion about.
      return { verdict: "untargeted", offenders: [] };
    }
    const { accounts, why } = accountsIn(command);
    const arns = [...command.matchAll(/\barn:[^\s'"]+/gi)]
      .map((m) => parseArn(m[0])).filter((a): a is Arn => a !== null);
    const denied = accounts.filter((a) => this.verdict(a, arns[0] ?? null) === "deny");
    if (denied.length > 0) return { verdict: "deny", offenders: denied };
    const bad = accounts.filter((a) => this.verdict(a, arns[0] ?? null) !== "allow");
    if (bad.length > 0) return { verdict: "unknown", offenders: bad };
    // An ARN that matches an allowed PREFIX is a positive statement about the
    // resource even when the ARN names no account -- an S3 ARN has an empty
    // account field by design, and the prefix is in the allow list precisely so
    // that resource can be named. Deny is checked first, above and here.
    if (accounts.length === 0 && arns.length > 0) {
      const text0 = arns.map((a) =>
        `arn:${a.partition}:${a.service}:${a.region}:${a.account}:${a.resource}`);
      if (this.deny.some((e) => e.prefix && text0.some((t) => t.startsWith(e.prefix!)))) {
        return { verdict: "deny", offenders: text0 };
      }
      if (this.entries.some((e) => e.prefix && text0.some((t) => t.startsWith(e.prefix!)))) {
        return { verdict: "allow", offenders: [] };
      }
    }
    if (why.length > 0) return { verdict: "unverifiable", offenders: why };
    return accounts.length > 0
      ? { verdict: "allow", offenders: [] }
      : { verdict: "untargeted", offenders: [] };
  }
}

// ── the principal as an asset ───────────────────────────────────────────────

/** The identifiers that identify in this world. An SSH host key identifies
 * nothing here; an ARN does. */
export const CLOUD_IDENTIFIERS = [
  "arn", // AWS: the canonical name of a principal or a resource
  "accountid",
  "objectid", // Azure AD object id
  "tenantid",
  "subscriptionid",
  "principalemail", // GCP service account
  "projectnumber",
  "uid", // k8s
] as const;

export interface Principal {
  provider: Provider;
  /** the canonical name: an ARN, an object id, a service-account email */
  id: string;
  account: string;
  /** what it is: user, role, service account, managed identity, node */
  kind?: string;
  /** how we came to hold it, which in cloud is the vantage */
  via?: string;
}

/** `aws sts get-caller-identity` and its equivalents, normalised.
 *
 * This world's `id`, and the first thing to run: a credential whose principal is
 * unknown is a credential whose blast radius is unknown.
 */
export function readCallerIdentity(provider: Provider, output: string): Principal | null {
  const t = output ?? "";
  if (provider === "aws") {
    const arn = /"Arn"\s*:\s*"([^"]+)"/.exec(t)?.[1] ?? /\barn:aws:(?:sts|iam)::[^\s"]+/.exec(t)?.[0];
    const acct = /"Account"\s*:\s*"?(\d{12})/.exec(t)?.[1] ?? parseArn(arn ?? "")?.account;
    if (!arn || !acct) return null;
    const res = parseArn(arn)?.resource ?? "";
    return {
      provider, id: arn, account: acct,
      kind: res.startsWith("assumed-role/") ? "assumed-role"
        : res.startsWith("user/") ? "user" : res.split("/")[0] || "unknown",
    };
  }
  if (provider === "azure") {
    const oid = /"(?:objectId|id)"\s*:\s*"([0-9a-f-]{36})"/i.exec(t)?.[1];
    const tid = /"tenantId"\s*:\s*"([0-9a-f-]{36})"/i.exec(t)?.[1];
    const sub = /"(?:subscriptionId|id)"\s*:\s*"([0-9a-f-]{36})"/i.exec(t)?.[1];
    if (!oid && !tid) return null;
    return {
      provider, id: oid ?? tid!, account: sub ?? tid ?? "",
      kind: /"userPrincipalName"/i.test(t) ? "user"
        : /servicePrincipal/i.test(t) ? "service-principal" : "unknown",
    };
  }
  if (provider === "gcp") {
    const mail = /\b([\w.+-]+@[\w-]+\.(?:iam\.)?gserviceaccount\.com)\b/.exec(t)?.[1] ??
      /"email"\s*:\s*"([^"]+)"/.exec(t)?.[1];
    if (!mail) return null;
    const project = /"project(?:_id|Id)"\s*:\s*"([^"]+)"/.exec(t)?.[1] ??
      mail.split("@")[1]?.split(".")[0] ?? "";
    return { provider, id: mail, account: project, kind: "service-account" };
  }
  const user = /"username"\s*:\s*"([^"]+)"/.exec(t)?.[1] ?? /\bsystem:serviceaccount:\S+/.exec(t)?.[0];
  return user ? { provider, id: user, account: "", kind: "k8s" } : null;
}

// ── role assumption as a vantage change ─────────────────────────────────────

/** A pivot whose vantage is a CREDENTIAL.
 *
 * `ip route get` has nothing to read here, so the derived-scope mechanism that
 * discloses a network pivot does not apply. What a client is owed instead is the
 * chain: which principal assumed which role, in which account, and what permitted
 * it. That chain IS the pivot, and it is what a CloudTrail entry will show them.
 */
export interface Assumption {
  from: string;
  to: string;
  account: string;
  /** the API that did it, which is also what their trail will say */
  how: string;
  evidence: string;
  at: number;
}

const ASSUME = [
  { re: /\bsts\s+assume-role(?:-with-(?:saml|web-identity))?\b/i, how: "sts:AssumeRole" },
  { re: /\baz\s+login\s+--identity\b/i, how: "azure managed identity" },
  { re: /\baz\s+account\s+set\b/i, how: "azure subscription switch" },
  { re: /\bgcloud\s+auth\s+(?:activate-service-account|print-access-token)/i,
    how: "gcp service account activation" },
  { re: /--impersonate-service-account\b/i, how: "gcp impersonation" },
  { re: /\bkubectl\s+.*--as[=\s]/i, how: "k8s user impersonation" },
] as const;

/** Is this command a vantage change, and by what mechanism? */
export function assumption(command: string): { how: string; role?: string } | null {
  const cmd = command ?? "";
  for (const a of ASSUME) {
    if (!a.re.test(cmd)) continue;
    const role = /--role-arn[=\s]+(['"]?)(arn:[^\s'"]+)\1/i.exec(cmd)?.[2] ??
      /--as[=\s]+(['"]?)([^\s'"]+)\1/i.exec(cmd)?.[2];
    return { how: a.how, role };
  }
  return null;
}

// ── reachability is permission ──────────────────────────────────────────────

/** "Principal P may call action A on resource R". The cloud reachability edge.
 *
 * The most valuable one is the same as on a network: THIS PRINCIPAL CAN REACH
 * SOMETHING WE CANNOT. A role we can assume that can read a bucket we cannot is
 * exactly the `canreach` edge, and it is the reason to enumerate IAM from every
 * principal rather than only from the first.
 */
export interface Permission {
  principal: string;
  action: string;
  resource: string;
  /** allowed, denied, or we only know it was claimed */
  effect: "allow" | "deny" | "claimed";
  evidence: string;
}

// ── the cost dimension ──────────────────────────────────────────────────────

/** Requests that BILL THE CLIENT, by API shape rather than by product name.
 *
 * "We enumerated thoroughly" can arrive as an invoice. The burst counter measures
 * requests and knows nothing about money, and a broad CloudWatch, Config or
 * Cost Explorer query is the usual way a careful enumeration becomes a line item.
 *
 * Matched by the OPERATION, the same way the destruction rule is, so a service
 * nobody here has heard of is covered by construction.
 */
const BILLED = [
  { re: /\b(get-metric-data|get-metric-statistics|list-metrics)\b/i, why: "CloudWatch metric queries are billed per metric requested", weight: 5 },
  { re: /\b(get-resource-config-history|select-resource-config|describe-config-rule)/i, why: "AWS Config queries are billed per evaluation", weight: 5 },
  { re: /\b(get-cost-and-usage|get-cost-forecast)\b/i, why: "Cost Explorer is billed per request", weight: 10 },
  { re: /\bstart-query\b|\bfilter-log-events\b|\bget-query-results\b/i, why: "a log scan is billed per byte scanned", weight: 20 },
  { re: /\b(athena|start-query-execution)\b/i, why: "Athena is billed per byte scanned", weight: 50 },
  { re: /\bselect-object-content\b|\bs3\s+sync\b|\bs3\s+cp\b.*--recursive/i, why: "a bulk object read is billed per request and per byte egressed", weight: 20 },
  { re: /\baz\s+monitor\s+(metrics|log-analytics)\b/i, why: "Azure Monitor queries are billed", weight: 5 },
  { re: /\bgcloud\s+logging\s+read\b/i, why: "Cloud Logging reads are billed per byte", weight: 5 },
] as const;

export interface Cost {
  weight: number;
  why: string[];
}

/** What this command is likely to cost, in relative units. Not money: a number
 * the rate accounting can add up and a threshold can be set against, because the
 * real price depends on a tenancy nobody here can see. */
export function cost(command: string): Cost {
  const why: string[] = [];
  let weight = 0;
  for (const b of BILLED) {
    if (b.re.test(command ?? "")) {
      weight += b.weight;
      why.push(b.why);
    }
  }
  return { weight, why };
}

// ── attribution, which the platform gives for free ──────────────────────────

/** Where this provider's trail is, for the report to cite.
 *
 * The egress requirement, satisfied by the platform. The report should cite the
 * trail rather than claim the traffic: a client can check their own log and see
 * exactly what we called, from where, with what user agent -- which is a stronger
 * statement than any assertion we could make about our own egress.
 */
export const TRAIL: Record<Provider, string> = {
  aws: "CloudTrail (management events; data events only if the client enabled them)",
  azure: "the Activity Log, and resource logs where diagnostic settings exist",
  gcp: "Cloud Audit Logs (Admin Activity is always on; Data Access is opt-in)",
  k8s: "the API server audit log, if the cluster enables one",
};

export function attribution(provider: Provider, window: { start?: string; end?: string }): string {
  return [
    `Every API call this engagement made is in ${TRAIL[provider]}.`,
    window.start
      ? `Filter it to ${window.start} .. ${window.end ?? "now"} and the source ` +
        `address and user agent of each call are there.`
      : "",
    "This report cites that trail rather than claiming the traffic: the client's " +
      "own log is better evidence of what we did than our account of it.",
  ].filter(Boolean).join(" ");
}
