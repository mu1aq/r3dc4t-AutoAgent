/** The local knowledge base, as tools.
 *
 * pi ships no web tools, so an agent with no research capability is the state
 * this replaces in part. It replaces it in a way that is better than a browser
 * for an engagement: an engagement that researches a technique against
 * github.com tells github.com, and anyone watching it, what is being researched.
 * These queries leave no trace outside the attack host.
 *
 * The doctrine still holds. These sources are a REFERENCE -- what an error means,
 * what a binary can be made to do, whether a public proof of concept exists for a
 * version -- and not a plan. HackTricks is the one playbook-shaped source here and
 * its tool description says so: read it for the mechanism, not for the next step.
 * A technique read and not understood is the failure mode this whole system is
 * built to avoid.
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const BASE = process.env.REDCAT_KB ?? "http://127.0.0.1:8777";

async function ask(path: string, params: Record<string, string | undefined>, signal?: AbortSignal) {
  const u = new URL(path, BASE);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  const r = await fetch(u, { signal });
  const text = await r.text();
  if (!r.ok) throw new Error(`kb ${r.status}: ${text.slice(0, 300)}`);
  return text;
}

function tool(
  pi: ExtensionAPI,
  name: string,
  label: string,
  description: string,
  parameters: any,
  path: string,
  keys: string[],
) {
  pi.registerTool({
    name,
    label,
    description,
    parameters,
    async execute(_id: string, params: Record<string, unknown>, signal?: AbortSignal) {
      const q: Record<string, string | undefined> = {};
      for (const k of keys) {
        const v = params[k];
        if (v !== undefined && v !== null && v !== "") q[k] = String(v);
      }
      try {
        return { content: [{ type: "text", text: await ask(path, q, signal) }], details: {} };
      } catch (e) {
        // A knowledge base that is down must not look like a knowledge base that
        // has no answer: those lead to opposite next moves.
        return {
          content: [{
            type: "text",
            text: `knowledge base unreachable at ${BASE}: ${(e as Error).message}\n` +
              `Start it with: docker compose -f kb/compose.yml up -d\n` +
              `This is a TOOLING failure, not an absence of information.`,
          }],
          details: {},
          isError: true,
        };
      }
    },
  });
}

export default function (pi: ExtensionAPI) {
  tool(pi, "kb_search", "KB search",
    "Full-text search across the local offline knowledge base: HackTricks, " +
    "PayloadsAllTheThings, GTFOBins, LOLBAS, LOLDrivers, PoC-in-GitHub, " +
    "Exploit-DB and the payload templates. " +
    "Search by the QUESTION you have -- an error string, a protocol behaviour, a " +
    "version -- not by the service in front of you. Returns ids; read one with " +
    "kb_doc. Prefer the specific tools below when the question fits them.",
    Type.Object({
      q: Type.String({ description: "words to search for; an error message works well" }),
      source: Type.Optional(Type.String({
        description: "restrict to hacktricks | payloads | gtfobins | lolbas | " +
          "loldrivers | pocingithub | exploitdb | revshells",
      })),
      limit: Type.Optional(Type.Number({ description: "results, default 8, max 50" })),
      width: Type.Optional(Type.Number({
        description: "snippet width in TOKENS, 8-64, default 24. Raise it when " +
          "the title did not settle whether this is the right page",
      })),
    }),
    "/search", ["q", "source", "limit", "width"]);

  tool(pi, "kb_doc", "KB document",
    "Read one knowledge base document by id, in line ranges. HackTricks and " +
    "PayloadsAllTheThings are both long and PLAYBOOK-SHAPED: read them for the " +
    "MECHANISM -- what the protocol permits, what a response proves, why the " +
    "payload has the shape it has -- and not as a list of steps to execute. A " +
    "technique you cannot explain is one you cannot debug when it fails, and " +
    "both of these will hand you one you cannot explain.\n" +
    "Pass the same `q` you searched with and the answer names the LINES the " +
    "words are on, so the next call is offset=<line> rather than a scroll " +
    "through a 400-line page.",
    Type.Object({
      id: Type.String({ description: "document id from kb_search, e.g. gtfobins:tar" }),
      q: Type.Optional(Type.String({
        description: "the words you searched for; returns the lines they appear on",
      })),
      offset: Type.Optional(Type.Number({ description: "first line, default 0" })),
      limit: Type.Optional(Type.Number({ description: "lines, default 400, max 2000" })),
    }),
    "/doc", ["id", "q", "offset", "limit"]);

  tool(pi, "kb_binary", "Binary capabilities",
    "What a binary can be made to do: GTFOBins for unix, LOLBAS for signed " +
    "Windows binaries. Ask by name when you have found one on the target " +
    "(name=tar), or by function when you know what you need and not what is " +
    "available (function=suid). This is a fact table, not a technique: it tells " +
    "you what is POSSIBLE with what is installed.",
    Type.Object({
      name: Type.Optional(Type.String({ description: "binary name, e.g. tar, certutil" })),
      function: Type.Optional(Type.String({
        description: "capability, e.g. suid, sudo, file-read, capabilities, download, execute",
      })),
    }),
    "/binary", ["name", "function"]);

  tool(pi, "kb_poc", "Public PoC for a CVE",
    "Public proof-of-concept repositories for a CVE, newest and most-starred " +
    "first. A REPOSITORY IS NOT EVIDENCE: a finding that cites one cites a link. " +
    "Research the MECHANISM the PoC exploits -- the commit that fixed the bug " +
    "teaches more than the script that triggers it -- and cite that. A PoC " +
    "written for a different build is how a live path gets buried under a false " +
    "negative. The answer carries the date this index was built, because " +
    "PoC-in-GitHub is committed to daily: \"no PoC exists\" and \"no PoC existed " +
    "when this was indexed\" are different answers.",
    Type.Object({ cve: Type.String({ description: "e.g. CVE-2024-23897" }) }),
    "/poc", ["cve"]);

  tool(pi, "kb_exploit", "Exploit-DB",
    "Exploit-DB by CVE, by platform and type, or by id: 47k entries with the CVE " +
    "ids they name. Without code=1 you get the metadata, which is usually the " +
    "answer -- does an exploit exist, for what platform, is it verified, which CVE. " +
    "Reading the code is a deliberate second step: an exploit written for another " +
    "build is how a live path gets buried under a false negative, so read it to " +
    "understand what it assumes about the target before you run anything.",
    Type.Object({
      cve: Type.Optional(Type.String({ description: "e.g. CVE-2021-4034" })),
      id: Type.Optional(Type.String({ description: "Exploit-DB id, e.g. 50689" })),
      platform: Type.Optional(Type.String({ description: "linux, windows, multiple, php, ..." })),
      type: Type.Optional(Type.String({ description: "local, remote, webapps, dos, shellcode" })),
      q: Type.Optional(Type.String({ description: "words in the description" })),
      code: Type.Optional(Type.Boolean({
        description: "with id, return the exploit source instead of the metadata",
      })),
    }),
    "/exploit", ["cve", "id", "platform", "type", "q", "code"]);

  tool(pi, "kb_payload", "Payload templates",
    "Reverse shell, bind shell and msfvenom templates with their placeholders " +
    "left in: {ip}, {port}, {shell}. Mechanics, which is what this is for -- " +
    "quoting, encoding and the dialect differences that cost turns and teach " +
    "nothing. Bind the listener to the interface that reaches the target, not to " +
    "every interface.",
    Type.Object({
      kind: Type.Optional(Type.String({
        description: "ReverseShell | BindShell | MSFVenom | HoaxShell | Assembled",
      })),
      os: Type.Optional(Type.String({ description: "linux | mac | windows" })),
      name: Type.Optional(Type.String({ description: "template name, e.g. 'Bash -i', powershell" })),
    }),
    "/payload", ["kind", "os", "name"]);

  tool(pi, "kb_driver", "Vulnerable or malicious drivers",
    "LOLDrivers: drivers known to be vulnerable or malicious, by name or SHA256. " +
    "Relevant when a Windows host loads a third-party driver, and relevant to the " +
    "REPORT as well: a vulnerable signed driver on a client's estate is a finding " +
    "whether or not it was used.",
    Type.Object({ name: Type.String({ description: "driver name or SHA256" }) }),
    "/driver", ["name"]);

  tool(pi, "kb_facets", "What a filter can be given",
    "What VALUES a knowledge base column actually holds, with a row count each. " +
    "Ask it before guessing a filter: `kb_binary` takes function=suid, and " +
    "nothing told you that `suid` is a word this corpus uses -- a guess that " +
    "misses returns an empty answer that reads exactly like \"nothing is known " +
    "about that\", which is the wrong conclusion and an expensive one.\n" +
    "With no `of`, lists the facets themselves.",
    Type.Object({
      of: Type.Optional(Type.String({
        description: "e.g. capability.function, driver.category, exploit.platform, doc.source",
      })),
      contains: Type.Optional(Type.String({ description: "only values containing this" })),
      limit: Type.Optional(Type.Number({ description: "values, default 80, max 500" })),
    }),
    "/facets", ["of", "contains", "limit"]);

  pi.registerCommand("kb", {
    description: "knowledge base status: what is indexed and how big it is",
    handler: async (_args: string, ctx: any) => {
      try {
        ctx.ui?.notify?.(await ask("/stats", {}), "info");
      } catch (e) {
        ctx.ui?.notify?.(`kb unreachable at ${BASE}: ${(e as Error).message}`, "error");
      }
    },
  });
}
