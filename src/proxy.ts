/** The recording proxy. One process, two jobs.
 *
 * It is the declared way out AND the evidence substrate, and that is not a
 * coincidence: the place that decides whether a packet may leave is the place
 * that sees the packet. Building them separately would mean two views of the same
 * traffic and a reason for them to disagree.
 *
 * What each job buys:
 *
 *   EGRESS. The destination is checked AT DIAL TIME, against the address the
 *   socket actually goes to. `src/scope.ts` reads the text of a command and
 *   cannot see a name that resolves elsewhere; this can, because by the time it
 *   decides, the name has resolved. That is a correctness fix to the control this
 *   harness relies on most.
 *
 *   EVIDENCE. The request and the response are written to the run directory, so a
 *   finding cites a captured exchange rather than an event id. A snapshot
 *   survives retention pruning; a pointer into a log does not.
 *
 * HTTP only, and deliberately: a CONNECT tunnel is recorded as a tunnel -- its
 * bytes are TLS and nothing here will decrypt them -- so what this captures is the
 * plaintext exchange and the fact that an encrypted one happened, with its
 * destination and its size. Intercepting TLS would mean a CA on the attack host
 * and a man in the middle of the client's traffic, which is a larger thing to own
 * than the evidence is worth.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { connect as tcpConnect } from "node:net";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { lookup } from "node:dns/promises";
import { decideAddress, type Policy } from "./egress.ts";

export interface Exchange {
  id: string;
  at: number;
  method: string;
  host: string;
  /** the address the socket actually went to, which is the point */
  address: string;
  port: number;
  target: string;
  /** verbatim, truncated. This is what a finding cites. */
  request: string;
  response: string;
  status?: number;
  bytes: number;
  /** `tunnel` for CONNECT: the bytes are TLS and are counted, not read */
  kind: "http" | "tunnel";
  blocked?: string;
}

export interface ProxyOptions {
  rundir: string;
  policy: Policy;
  /** 127.0.0.1 only. A proxy on every interface is a proxy somebody else can use,
   * and an open proxy on a client network is a finding against us. */
  host?: string;
  port?: number;
  maxCapture?: number;
  /** called on every decision, so the harness can brake and record */
  onExchange?: (e: Exchange) => void;
}

export interface Running {
  server: Server;
  port: number;
  /** `http://127.0.0.1:<port>`, the value every tool's proxy flag takes */
  url: string;
  exchanges: Exchange[];
  close: () => Promise<void>;
}

function id(seed: string): string {
  return createHash("sha256").update(`${seed}${Math.random()}`).digest("hex").slice(0, 12);
}

/** Resolve a name to every address it answers with.
 *
 * All of them, not the first: a name with four A records reaches any of them, and
 * a gate that checks one has checked a quarter of the destination. */
export async function resolveAll(host: string): Promise<string[]> {
  try {
    const rs = await lookup(host, { all: true, family: 4 });
    return rs.map((r) => r.address);
  } catch {
    return [];
  }
}

function parseRequestLine(head: string): { method: string; target: string; version: string } | null {
  const m = /^([A-Z]+)\s+(\S+)\s+(HTTP\/[\d.]+)/.exec(head);
  return m ? { method: m[1], target: m[2], version: m[3] } : null;
}

function hostPortOf(method: string, target: string, head: string): { host: string; port: number } {
  if (method === "CONNECT") {
    const [h, p] = target.split(":");
    return { host: h, port: Number(p || 443) };
  }
  try {
    const u = new URL(target);
    return { host: u.hostname, port: Number(u.port || (u.protocol === "https:" ? 443 : 80)) };
  } catch {
    const h = /^host:\s*(\S+)/im.exec(head)?.[1] ?? "";
    const [name, p] = h.split(":");
    return { host: name, port: Number(p || 80) };
  }
}

/** Start the proxy. Loopback only, and it returns the URL every tool's proxy flag
 * takes. */
export async function start(o: ProxyOptions): Promise<Running> {
  const host = o.host ?? "127.0.0.1";
  const max = Number(o.maxCapture ?? 64_000);
  const exchanges: Exchange[] = [];
  const dir = join(o.rundir, "findings", "exchanges");
  mkdirSync(dir, { recursive: true });

  const record = (e: Exchange) => {
    exchanges.push(e);
    // One file per exchange: a finding cites a path, and a path survives
    // retention pruning because it is a snapshot rather than a pointer into a log
    // that gets rotated.
    appendFileSync(join(dir, `${e.id}.txt`), [
      `# ${e.id} ${new Date(e.at).toISOString()}`,
      `# ${e.method} ${e.target}`,
      `# host ${e.host} -> ${e.address}:${e.port} (${e.kind})`,
      e.blocked ? `# BLOCKED: ${e.blocked}` : "",
      "",
      "--- request ---",
      e.request,
      "",
      "--- response ---",
      e.response,
      "",
    ].filter(Boolean).join("\n"));
    o.onExchange?.(e);
  };

  // Every socket the proxy is holding, so a close is a close.
  const live = new Set<Socket>();

  const server = createServer((client: Socket) => {
    live.add(client);
    client.on("close", () => live.delete(client));
    let head = "";
    let decided = false;

    const refuse = (why: string, e: Partial<Exchange>) => {
      // 403 rather than a silent drop: a tool that gets no answer retries, and a
      // retry loop against a blocked destination looks like the destination is
      // slow rather than forbidden.
      client.end(
        `HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\n` +
        `Connection: close\r\n\r\nredcat egress: ${why}\n`,
      );
      record({
        id: id(why), at: Date.now(), method: e.method ?? "?", host: e.host ?? "?",
        address: e.address ?? "", port: e.port ?? 0, target: e.target ?? "",
        request: head.slice(0, max), response: `403 ${why}`, bytes: 0,
        kind: e.kind ?? "http", blocked: why,
      });
    };

    client.on("error", () => client.destroy());

    const onData = async (chunk: Buffer) => {
      if (decided) return;
      head += chunk.toString("latin1");
      if (!head.includes("\r\n\r\n") && head.length < 16_384) return;
      decided = true;
      client.pause();

      const line = parseRequestLine(head);
      if (!line) return refuse("unreadable request", {});
      const { host: name, port } = hostPortOf(line.method, line.target, head);
      if (!name) return refuse("no destination in the request", { method: line.method });

      // DNS AT DIAL TIME. The command said a name; this is the address.
      const addresses = /^\d+\.\d+\.\d+\.\d+$/.test(name) ? [name] : await resolveAll(name);
      if (addresses.length === 0) {
        return refuse(`${name} resolved to nothing`, {
          method: line.method, host: name, port, target: line.target,
        });
      }
      const verdicts = addresses.map((a) => decideAddress(o.policy, a, name));
      const worst = verdicts.find((v) => v.verdict === "never") ??
        verdicts.find((v) => v.verdict === "deny") ??
        verdicts.find((v) => v.verdict === "unknown");
      if (worst) {
        return refuse(
          `${worst.why} (the command named ${name}; the socket would have gone to ` +
          `${addresses.join(", ")})`,
          { method: line.method, host: name, address: addresses[0], port, target: line.target,
            kind: line.method === "CONNECT" ? "tunnel" : "http" },
        );
      }

      const address = addresses[0];
      // A proxy receives the request-target in ABSOLUTE form (`GET
      // http://host/path`) and an origin server expects ORIGIN form (`GET
      // /path`). RFC 9112 says a server must accept absolute-form, and in
      // practice some route differently on it, some 400, and the ones that work
      // log the absolute URI -- so the captured evidence would not look like what
      // the target actually received. Rewriting is what a proxy is for.
      const forwarded = line.method === "CONNECT" ? head : (() => {
        let origin = "/";
        try {
          const u = new URL(line.target);
          origin = `${u.pathname}${u.search}`;
        } catch {
          origin = line.target.startsWith("/") ? line.target : "/";
        }
        const rest = head.slice(head.indexOf("\r\n") + 2);
        const withHost = /^host:/im.test(rest)
          ? rest
          : `Host: ${name}${port === 80 ? "" : `:${port}`}\r\n${rest}`;
        return `${line.method} ${origin} ${line.version}\r\n${withHost}`;
      })();

      const upstream: Socket = tcpConnect({ host: address, port }, () => {
        if (line.method === "CONNECT") {
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        } else {
          upstream.write(Buffer.from(forwarded, "latin1"));
        }
        client.resume();
      });

      let response = "";
      let bytes = 0;
      const tunnel = line.method === "CONNECT";
      // A separate latch. The first version reused `decided`, which also meant
      // "the head has been parsed", and the two purposes fought: with HTTP/1.1
      // keep-alive the upstream never ends, so the exchange was forwarded
      // correctly and recorded NOT AT ALL. Measured, not supposed.
      let recorded = false;
      upstream.on("data", (d: Buffer) => {
        bytes += d.length;
        // A CONNECT tunnel's bytes are TLS. Counting them and recording the
        // destination is honest; decrypting them would need a CA on the attack
        // host and a man in the middle of the client's traffic.
        if (!tunnel && response.length < max) response += d.toString("latin1");
        client.write(d);
      });
      live.add(upstream);
      upstream.on("close", () => live.delete(upstream));
      client.on("data", (d: Buffer) => upstream.write(d));
      const finish = () => {
        if (recorded) return;
        recorded = true;
        record({
          id: id(line.target), at: Date.now(), method: line.method, host: name,
          address, port, target: line.target,
          // What the TARGET received, not what the tool typed: the evidence is
          // only evidence if it is the exchange that happened.
          request: forwarded.slice(0, max),
          response: tunnel
            ? `(TLS tunnel, ${bytes} bytes; not decrypted on purpose)`
            : response.slice(0, max),
          status: Number(/^HTTP\/[\d.]+ (\d{3})/.exec(response)?.[1] ?? 0) || undefined,
          bytes, kind: tunnel ? "tunnel" : "http",
        });
      };
      // Record when the EVIDENCE exists, not when the socket happens to close.
      // For a plain request that is the moment the response head is complete:
      // keep-alive means the upstream may never end, and a tool that reads its
      // answer and moves on leaves the connection open behind it.
      const maybeEarly = () => {
        if (tunnel || recorded) return;
        if (response.includes("\r\n\r\n")) finish();
      };
      upstream.on("data", maybeEarly);
      upstream.on("end", finish);
      upstream.on("close", finish);
      // ...and whichever side goes away first, the exchange is already captured.
      client.on("end", finish);
      client.on("close", finish);
      upstream.on("error", (err) => {
        response ||= `(upstream error: ${(err as Error).message})`;
        finish();
        client.destroy();
      });
    };

    client.on("data", (c) => void onData(c));
  });

  await new Promise<void>((res, rej) => {
    server.once("error", rej);
    server.listen(o.port ?? 0, host, () => res());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    server,
    port,
    url: `http://${host}:${port}`,
    exchanges,
    // `server.close()` stops ACCEPTING and waits for every live connection. With
    // HTTP/1.1 keep-alive those connections do not end on their own, so a plain
    // close never resolves -- the run would hang at the end holding sockets to the
    // client's network, which is the one state a finished engagement must not be
    // in. Measured: the first version of this hung a test for two minutes.
    close: () => new Promise<void>((res) => {
      server.close(() => res());
      (server as any).closeAllConnections?.();
      for (const s of live) s.destroy();
      live.clear();
    }),
  };
}

/** The evidence a finding cites: the captured exchange, by id. */
export function citation(rundir: string, e: Exchange): string {
  return join("findings", "exchanges", `${e.id}.txt`);
}
