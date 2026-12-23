/** The knowledge base, as the HARNESS uses it.
 *
 * `ext/kb.ts` exposes it to the model as six tools. This is the other direction:
 * the harness asking it a question the agent should not have to remember to ask.
 *
 * One case carries the file. When enumeration finds a SUID binary or a signed
 * Windows binary on a host, what that binary can be made to do is a FACT ABOUT
 * THAT ASSET -- it belongs in `recon/`, next to the other things the asset can do,
 * not in a separate lookup the agent has to think of. Making the agent remember
 * is how a thorough enumeration ends up uncombined, which is the thing the
 * inventory gate exists to prevent.
 */

const BASE = process.env.REDCAT_KB ?? "http://127.0.0.1:8777";

export interface Capability {
  source: string;
  binary: string;
  function: string;
  context?: string;
  detail?: string;
  doc_id?: string;
}

async function ask(path: string, params: Record<string, string> = {}): Promise<any> {
  const u = new URL(path, BASE);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`kb ${r.status}`);
  return r.json();
}

/** What this binary can be made to do, or [] when the base is unreachable.
 *
 * Unreachable is NOT the same as "nothing known", and a caller that conflates
 * them records a false negative about the asset. The distinction is the caller's
 * to make, which is why this returns null for one and [] for the other. */
export async function capabilities(name: string): Promise<Capability[] | null> {
  try {
    const r = await ask("/binary", { name });
    return (r?.capabilities ?? []) as Capability[];
  } catch {
    return null;
  }
}

/** What a report cites. A finding that names an exploit or a PoC names a
 * SNAPSHOT, and a report whose inputs are unknown cannot be defended. */
export async function version(): Promise<string> {
  try {
    const v = await ask("/version");
    const per = v?.source_head_dates
      ? Object.entries(v.source_head_dates)
          .map(([s, d]) => `${s}@${String(d).slice(0, 10) || "?"}`).join(", ")
      : "";
    return `built ${v?.built_at ?? "unknown"}${per ? `; sources ${per}` : ""}` +
      `${v?.disabled ? `; disabled ${v.disabled.join(",")}` : ""}`;
  } catch {
    return "unreachable at report time — the inputs to any citation below are unknown";
  }
}
