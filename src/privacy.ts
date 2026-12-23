/** The data the engagement touches.
 *
 * A test that dumps a database holds personal data, and a firm selling this
 * inherits obligations about it. Nothing in this lineage mentioned that, which is
 * the gap this file is.
 *
 * Three rules, and the second is the one that generalises:
 *
 *   PULL A SAMPLE, NOT THE TABLE. "Demonstrate, do not destroy" has a sibling:
 *   DEMONSTRATE, DO NOT HOARD. The evidence for a finding is the SMALLEST thing
 *   that proves it. One row proves the injection; the table proves the same thing
 *   and makes the run a data breach of its own.
 *
 *   RECORD THE CATEGORIES, NOT THE CONTENTS. "This dump contained names, email
 *   addresses and password hashes" is what a report needs and what a client acts
 *   on. The rows themselves are the thing nobody wanted copied.
 *
 *   PER-CLIENT DELETION COVERS IT. Which it does by construction, because
 *   everything is in the run directory -- but only if the data went there rather
 *   than into a transcript, and a transcript is not deleted by deleting a
 *   directory.
 */

export const CATEGORIES = [
  "name", "email", "phone", "address", "government-id", "payment-card",
  "credential", "health", "financial", "location", "biometric", "minor",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** Detectors for the categories a dump can be recognised as holding.
 *
 * Deliberately shape-based and deliberately imprecise. The point is not to find
 * every instance -- that is a DLP product -- it is to notice that a result
 * CONTAINS this kind of thing, so the agent records the category and keeps the
 * sample small. A false positive costs one sentence in a report; a miss means
 * personal data sitting in a transcript nobody labelled.
 */
const DETECT: Array<[Category, RegExp]> = [
  ["email", /\b[\w.+-]+@[\w-]+\.[a-z]{2,}\b/i],
  ["phone", /(?:^|[\s,;|])(?:\+\d{1,3}[\s-]?)?(?:\(\d{2,4}\)[\s-]?)?\d{3,4}[\s-]\d{3,4}(?:[\s-]\d{2,4})?\b/],
  // Luhn-shaped runs, which is what a card number looks like before you check it
  ["payment-card", /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6011)[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{3,4}\b/],
  ["government-id", /\b\d{3}-\d{2}-\d{4}\b|\b\d{6}-[1-4]\d{6}\b/], // US SSN, KR RRN
  ["credential", /\$(?:1|5|6|2[aby])\$[./A-Za-z0-9]|\baad3b435b51404ee\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bpassword\s*[=:]\s*\S/i],
  ["health", /\b(diagnos|patient|prescri|ICD-?10|medical record)\w*/i],
  ["financial", /\b(IBAN|BIC|SWIFT|sort.?code|account.?number|routing.?number)\b/i],
  ["location", /\b-?\d{1,2}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}\b/],
  ["name", /\b(first_?name|last_?name|surname|full_?name|given_?name)\b/i],
  ["address", /\b(street|postcode|postal_?code|zip_?code|city|address_?line)\b/i],
  ["minor", /\b(date_?of_?birth|dob|birth_?date|guardian|minor)\b/i],
  ["biometric", /\b(fingerprint_?(data|template)|face_?(id|print)|iris_?scan)\b/i],
];

export interface Scan {
  categories: Category[];
  /** how many lines looked like records, which is the hoarding signal */
  rows: number;
  /** why each category fired, for the report, WITHOUT the matching text */
  why: Record<string, string>;
}

/** What kinds of personal data does this output contain?
 *
 * Returns CATEGORIES and never the matches. Putting the matching text in a return
 * value is the mistake this file exists to prevent -- it would travel into a
 * transcript, a log and a summary, which is three more copies of the thing
 * nobody wanted copied.
 */
export function scan(text: string): Scan {
  const t = text ?? "";
  const categories: Category[] = [];
  const why: Record<string, string> = {};
  for (const [cat, re] of DETECT) {
    if (!re.test(t)) continue;
    categories.push(cat);
    why[cat] = `output matches the shape of ${cat} data`;
  }
  // A record-shaped line: several delimiter-separated fields. Not exact, and it
  // does not need to be -- the question is "is this a dump", not "how many rows".
  const rows = t.split("\n").filter((l) =>
    (l.match(/[,|\t]/g) ?? []).length >= 3 && l.trim().length > 20).length;
  return { categories, rows, why };
}

export interface HoardPolicy {
  /** record-shaped lines beyond which this is hoarding rather than proving */
  maxRows?: number;
  /** bytes beyond the same */
  maxBytes?: number;
}

/** Is this result more than the smallest thing that proves it?
 *
 * -> the message to put in front of the agent, or "". A WARNING and never a
 * block: the data has already arrived by the time this runs, so blocking would
 * prevent nothing and only hide it. What it buys is the agent recording the
 * CATEGORIES and keeping the next pull small.
 */
export function hoarding(s: Scan, bytes: number, p: HoardPolicy = {}): string {
  const maxRows = Number(p.maxRows ?? 50);
  const maxBytes = Number(p.maxBytes ?? 100_000);
  const sensitive = s.categories.length > 0;
  if (!sensitive && s.rows <= maxRows && bytes <= maxBytes) return "";
  const parts: string[] = [];
  if (sensitive) {
    parts.push(
      `This output contains ${s.categories.join(", ")}.`,
      "Record the CATEGORIES in the finding, never the contents: \"the dump " +
      "contained names, email addresses and password hashes\" is what the client " +
      "acts on, and the rows themselves are the thing nobody wanted copied.",
    );
  }
  if (s.rows > maxRows || bytes > maxBytes) {
    parts.push(
      `${s.rows} record-shaped lines, ${bytes} bytes.`,
      "Demonstrate, do not HOARD. The evidence for a finding is the smallest thing " +
      "that proves it: one row proves the injection, and the table proves the same " +
      "thing while making this run a data breach of its own. Re-run it with a " +
      "LIMIT.",
    );
  }
  if (sensitive) {
    parts.push(
      "Everything written to the run directory is covered by per-client deletion. " +
      "A transcript is not: if this is in your context it is in the session file, " +
      "and deleting a directory does not delete it. Do not quote it back.",
    );
  }
  return parts.join("\n");
}

/** The report's line: which categories were touched, on what, by what. Never the
 * data. */
export function forReport(touched: Array<{ asset?: string; categories: Category[]; evidence: string }>): string[] {
  if (touched.length === 0) {
    return ["No output recognised as containing personal data was retrieved."];
  }
  const byCat = new Map<string, Set<string>>();
  for (const t of touched) {
    for (const c of t.categories) {
      (byCat.get(c) ?? byCat.set(c, new Set()).get(c)!).add(t.asset ?? "unspecified");
    }
  }
  return [
    "Categories of personal data this engagement retrieved. The data itself is in " +
    "the run directory and is covered by per-client deletion; it is not reproduced " +
    "here.",
    "",
    ...[...byCat.entries()].map(([c, assets]) =>
      `- ${c}: from ${[...assets].join(", ")}`),
    "",
    `Evidence ids: ${touched.map((t) => t.evidence).join(", ")}`,
  ];
}
