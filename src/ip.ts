/** The two address questions the scope check asks, without a dependency.
 *
 * Python had `ipaddress`. Only three things are needed: is this text an address,
 * is an address inside a CIDR, and what address did an agent mean when it wrote
 * 167772161 instead of 10.0.0.1.
 */
export function parseIPv4(text: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text.trim());
  if (!m) return null;
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    const o = Number(m[i]);
    if (o > 255) return null;
    n = n * 256 + o;
  }
  return n >>> 0;
}

export function formatIPv4(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

/** Is `host` inside `cidr`? Both IPv4; anything else is false, never a throw. */
export function inNetwork(cidr: string, host: string): boolean {
  const [net, bitsText] = cidr.split("/");
  const bits = Number(bitsText);
  const n = parseIPv4(net);
  const h = parseIPv4(host.split("/")[0]);
  if (n === null || h === null || !Number.isInteger(bits) || bits < 0 || bits > 32) {
    return false;
  }
  if (bits === 0) return true;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return ((n & mask) >>> 0) === ((h & mask) >>> 0);
}

/** 10.0.0.1 written as 167772161, 0xA000001 or 0012.0000.0000.0001.
 *
 * Only an agent routing around the gate writes these, but normalising them is a
 * few lines and the alternative is a documented hole.
 */
export function normalizeNumericHost(tok: string): string | null {
  const t = tok.trim().replace(/\.+$/, "");
  try {
    if (/^\d{8,10}$/.test(t)) {
      const n = Number(t);
      return n <= 0xffffffff ? formatIPv4(n) : null;
    }
    if (/^0[xX][0-9A-Fa-f]{1,8}$/.test(t)) return formatIPv4(parseInt(t, 16));
    if (/^0[0-7]{1,3}(\.0[0-7]{1,3}){3}$/.test(t)) {
      const parts = t.split(".").map((p) => parseInt(p, 8));
      if (parts.some((p) => p > 255)) return null;
      return parts.join(".");
    }
  } catch {
    return null;
  }
  return null;
}
