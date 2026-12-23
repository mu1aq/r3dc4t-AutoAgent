/** Web research, which pi does not ship.
 *
 * An agent on pi has no research capability at all unless one is built, and the
 * prompt mandates researching the MECHANISM -- the changelog that names the bug,
 * the commit that fixed it, the protocol document that says what is legal. The
 * offline knowledge base covers the part of that which is a lookup; this covers
 * the part that is a document nobody mirrored.
 *
 * TWO THINGS KEEP THIS SAFE AND THEY ARE BOTH ELSEWHERE.
 *
 *   `decide.isResearchFetch` decides whether a URL is research or engagement
 *   traffic, and the scope gate runs on this tool like any other -- an IP literal
 *   is never research, because that is how a fetch would reach the target
 *   directly, and a host the engagement names is engagement traffic whichever
 *   list it is on.
 *
 *   The spoiler gate decides whether a particular lookup may be made at all.
 *
 * So this module does no policy. It fetches and it converts, and it says what it
 * could not do rather than guessing.
 *
 * OPSEC, stated rather than assumed: a request from here leaves from the attack
 * host. Researching a technique against a vendor's site tells that site, and
 * anyone watching the link, what is suspected about the target. That is the
 * reason the knowledge base exists and the reason this is the second choice.
 */

export interface Fetched {
  url: string;
  status: number;
  contentType: string;
  /** text, converted from HTML when it was HTML */
  text: string;
  /** bytes received before truncation */
  bytes: number;
  truncated: boolean;
  /** links found, which is often the answer: the advisory links the commit */
  links: string[];
}

const BLOCK_TAGS = /<\/?(p|div|br|h[1-6]|li|tr|section|article|pre|blockquote)\b[^>]*>/gi;
const DROP = /<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi;
const TAG = /<[^>]+>/g;

/** HTML to text, crudely and on purpose.
 *
 * shortcut: a tag stripper, not a parser. It keeps block boundaries as newlines
 * and decodes the five XML entities plus nbsp. A page that needs a real DOM --
 * one that renders its content with JavaScript -- returns almost nothing here,
 * and saying so is better than adding a browser: the pages this is for are
 * changelogs, advisories, RFCs and commit views, and all of them are server
 * rendered.
 */
export function toText(html: string): string {
  return html
    .replace(DROP, " ")
    .replace(BLOCK_TAGS, "\n")
    .replace(TAG, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .split("\n").map((l) => l.trim()).join("\n")
    .trim();
}

export function links(html: string, base: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#]+)["']/gi)) {
    try {
      const u = new URL(m[1], base).toString();
      if (/^https?:/.test(u) && !out.includes(u)) out.push(u);
    } catch {
      /* a relative href that does not resolve */
    }
    if (out.length >= 60) break;
  }
  return out;
}

export class WebError extends Error {}

export interface FetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  /** A GENERIC client name. Never the operator's details: the user agent of a
   * research request is a thing the other end logs, and an engagement does not
   * put a client's name in somebody else's log. */
  userAgent?: string;
}

export async function get(url: string, o: FetchOptions = {}): Promise<Fetched> {
  const max = Number(o.maxBytes ?? 400_000);
  let r: Response;
  try {
    r = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(Number(o.timeoutMs ?? 20_000)),
      headers: {
        "user-agent": o.userAgent ?? "redcat-research/6",
        accept: "text/html,text/plain,application/json;q=0.9,*/*;q=0.5",
      },
    });
  } catch (e) {
    throw new WebError(
      `${url}: ${(e as Error).message}. This is a TOOLING or TRANSPORT failure, ` +
      `not an absence of information — the two lead to opposite next moves.`,
    );
  }
  const ct = r.headers.get("content-type") ?? "";
  const raw = await r.text();
  const truncated = raw.length > max;
  const body = truncated ? raw.slice(0, max) : raw;
  const html = /html|xml/i.test(ct) || /^\s*<(!doctype|html)/i.test(body);
  return {
    url: r.url || url,
    status: r.status,
    contentType: ct,
    text: html ? toText(body) : body,
    bytes: raw.length,
    truncated,
    links: html ? links(body, r.url || url) : [],
  };
}
