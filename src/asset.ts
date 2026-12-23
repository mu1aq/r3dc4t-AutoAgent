/** An asset is not an address.
 *
 * The far side of a tunnel renumbers the SAME machine: a host that was
 * 10.10.15.42 from outside is 172.16.3.8 from the foothold, and under
 * address-keying that is two assets, two coverage rows, two budgets, and a board
 * that can open the same hypothesis twice without noticing. So an asset is
 * identified by evidence that survives renumbering, and an address is one more
 * observation ABOUT it, scoped to a vantage point.
 *
 * Three classes of identifier, and the third is the one that is usually left out:
 *
 *   STRONG         one match merges two addresses into one asset.
 *   CORROBORATING  raises confidence and NEVER merges alone.
 *   DISQUALIFYING  the signals that mean do not merge at all.
 *
 * `verdicts.fingerprint()` already treats an address as incidental -- it
 * normalises every IPv4 literal to `IP`, so repeat detection survives
 * renumbering. That was an accident of writing a repeat detector; here it is the
 * deliberate version of the same idea.
 */

/** Strong identifiers, in the order a merge should trust them. The planted
 * marker is first: it is the cheapest, the most certain, and the only one we
 * control. */
export const STRONG = [
  "marker", // something we wrote there ourselves, once we had write access
  "sshhostkey", // SSH host key fingerprint
  "tlscert", // TLS certificate fingerprint
  "machinesid", // SMB machine SID
  "serverguid", // SMB server GUID
  "machineguid", // registry MachineGuid / product id, from a shell
] as const;

/** Raise confidence, never merge alone. Each of these is shared by design in
 * some normal deployment: a load balancer shares a certificate subject, an image
 * shares a build hash, a cluster shares an open-port fingerprint. */
export const CORROBORATING = [
  "mac", // only on the same L2 segment
  "spn", // Kerberos SPNs registered to the host
  "osbuild", // OS build number, with boot time
  "boottime",
  "httpserver", // Server / X-Powered-By / app build hash / favicon hash
  "portprint", // open ports in order, with banners
  "certsubject", // the subject and SANs, as opposed to the fingerprint
  "netbios",
  "dnsname",
] as const;

export type StrongKind = (typeof STRONG)[number];
export type Kind = StrongKind | (typeof CORROBORATING)[number];

export function isStrong(kind: string): kind is StrongKind {
  return (STRONG as readonly string[]).includes(kind);
}

export interface Observation {
  kind: Kind;
  value: string;
  /** the tool call that saw it. No evidence, not a fact. */
  evidence: string;
  at: number;
}

export interface Asset {
  id: string;
  /** Strong and corroborating identifiers, newest value last. A kind with more
   * than one value is a CHANGE, which is the split signal. */
  ids: Record<string, Observation[]>;
  /** Addresses per vantage: the same machine has different addresses depending
   * on where you are standing. */
  addresses: Record<string, string[]>;
  names: string[];
  os?: string;
  /** Surfaces this asset ANSWERED on. The host axis of coverage: the old
   * grouping had no target in it, so "which host was never reached on this
   * surface" could not be expressed at all. */
  surfaces?: string[];
  /** Effort spent against THIS asset. A run can spend its whole budget on one
   * host of twenty and no counter notices. */
  spent: number;
  /** Assets this one absorbed, and the one that absorbed it. History is never
   * deleted: the old observations belong to the old machine. */
  merged: string[];
  supersedes?: string;
  supersededBy?: string;
  at: number;
}

/** `v:<vantage>/<address>` until a strong identifier gives it a real name.
 *
 * Address-keyed on purpose while nothing better is known, and scoped to the
 * vantage, because the same address string means different machines from
 * different sides of a tunnel. */
export function addressKey(vantage: string, address: string): string {
  return `v:${vantage || "local"}/${address}`;
}

export function strongKey(kind: StrongKind, value: string): string {
  return `${kind}:${value.trim().toLowerCase()}`;
}

/** Which asset in the set carries this identifier, if any. */
export function byIdentifier(assets: Record<string, Asset>, kind: string, value: string): string {
  const want = value.trim().toLowerCase();
  for (const [id, a] of Object.entries(assets)) {
    for (const o of a.ids[kind] ?? []) {
      if (o.value.trim().toLowerCase() === want) return id;
    }
  }
  return "";
}

export type Decision =
  | { action: "same"; id: string }
  | { action: "merge"; into: string; from: string; on: StrongKind }
  | { action: "multihomed"; id: string; on: StrongKind }
  | { action: "split"; from: string; on: StrongKind; was: string }
  | { action: "distinct"; why: string }
  | { action: "unknown" };

/** What an observed identifier means for the asset set.
 *
 * The three answers that are not "same" are the whole point:
 *
 *   MERGE        a strong id already seen on another asset. Two addresses, one
 *                machine.
 *   MULTIHOMED   that other asset is ALSO answering right now, so this is one
 *                machine with two interfaces rather than one that moved. Still a
 *                merge -- with two live addresses, not a replacement.
 *   SPLIT        a strong id that CHANGED for an asset we already have. DHCP
 *                reuse or a rebuilt host. Nothing errors; the old facts are
 *                simply wrong now, so the asset splits and the old observations
 *                stay with the old machine. Deleting them would rewrite history.
 */
export function classify(
  assets: Record<string, Asset>,
  candidate: string,
  kind: string,
  value: string,
  liveAddresses: Set<string> = new Set(),
): Decision {
  if (!isStrong(kind)) return { action: "unknown" };
  const holder = byIdentifier(assets, kind, value);
  const mine = assets[candidate];
  const seen = (mine?.ids[kind] ?? []).map((o) => o.value.trim().toLowerCase());
  const want = value.trim().toLowerCase();

  // A strong id that changed for the same asset. Checked before the merge,
  // because the same observation is both from the other side.
  if (mine && seen.length > 0 && !seen.includes(want)) {
    return { action: "split", from: candidate, on: kind, was: seen[seen.length - 1] };
  }
  if (!holder) return mine ? { action: "same", id: candidate } : { action: "unknown" };
  if (holder === candidate) return { action: "same", id: candidate };

  // Both answering at once: one asset, two interfaces.
  const other = assets[holder];
  const otherLive = Object.values(other.addresses).flat().some((a) => liveAddresses.has(a));
  const mineLive = Object.values(mine?.addresses ?? {}).flat().some((a) => liveAddresses.has(a));
  if (otherLive && mineLive) return { action: "multihomed", id: holder, on: kind };
  return { action: "merge", into: holder, from: candidate, on: kind };
}

/** A different host key for the same NAME is a proxy, a load balancer, or
 * somebody else's host. Never a merge, and worth saying out loud, because the
 * naive reading of it is "the host key rotated".
 *
 * Deliberately separate from `classify`: that function answers "are these the
 * same asset", and this one answers "is the NAME lying to me", which is a
 * question about the resolution rather than about the machine.
 */
export function disqualified(
  assets: Record<string, Asset>, name: string, kind: string, value: string,
): string {
  if (!isStrong(kind) || !name) return "";
  const want = value.trim().toLowerCase();
  for (const a of Object.values(assets)) {
    if (!a.names.includes(name)) continue;
    for (const o of a.ids[kind] ?? []) {
      if (o.value.trim().toLowerCase() !== want) {
        return `${name} answers with a different ${kind} than ${a.id} did ` +
          `(${o.value.slice(0, 24)} then ${value.slice(0, 24)}): a proxy, a load ` +
          `balancer, or somebody else's host. Not a merge.`;
      }
    }
  }
  return "";
}

/** Confidence that two assets are the same machine: strong matches are what
 * decide, corroborating ones only move the number. */
export function confidence(a: Asset, b: Asset): number {
  let strong = 0;
  let weak = 0;
  for (const kind of Object.keys(a.ids)) {
    const mine = new Set((a.ids[kind] ?? []).map((o) => o.value.trim().toLowerCase()));
    const theirs = (b.ids[kind] ?? []).map((o) => o.value.trim().toLowerCase());
    if (!theirs.some((v) => mine.has(v))) continue;
    if (isStrong(kind)) strong += 1;
    else weak += 1;
  }
  if (strong > 0) return Math.min(1, 0.9 + 0.02 * (strong - 1) + 0.01 * weak);
  return Math.min(0.75, 0.15 * weak);
}
