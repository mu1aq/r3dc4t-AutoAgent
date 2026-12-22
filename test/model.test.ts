/** The pin, asserted. Model settings change only on purpose, so the test is here
 * to make an accidental change loud -- and above all to catch the two files
 * drifting apart, which is a silent failure: a pattern pi cannot resolve is
 * fuzzy-matched to a neighbouring model and the run answers on a generation
 * nobody chose. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { load } from "../src/config.ts";
import { pick } from "../src/route.ts";

const cfg = load(".");
const models = JSON.parse(readFileSync(".pi/agent/models.json", "utf8"));

test("the pin names the generation it means", () => {
  assert.equal(cfg.model.provider, "claude-code");
  assert.equal(cfg.model.primary, "claude-opus-5");
  assert.equal(cfg.model.fallback, "claude-opus-4-8");
});

test("every pinned id is DECLARED, because a pattern alone selects a neighbour", () => {
  // `claude-code/claude-opus-5` fuzzy-matched the discovered claude-opus-5-5 and
  // the run answered on 5.5 without saying so. Declaring the id makes it exact.
  const declared: string[] = (models.providers[cfg.model.provider].models ?? [])
    .map((m: any) => m.id);
  for (const id of [cfg.model.primary, cfg.model.fallback]) {
    assert.ok(declared.includes(id), `${id} is pinned but not declared in models.json`);
  }
});

test("the fallback is a different model from the primary", () => {
  // A fallback that retries the same model is a retry, not a fallback.
  assert.notEqual(cfg.model.fallback, cfg.model.primary);
});

test("a retry goes to the fallback, and nothing else does", () => {
  const pin = { provider: "claude-code", primary: cfg.model.primary, fallback: cfg.model.fallback };
  const find = (id: string) => (id === pin.primary || id === pin.fallback ? { id } : undefined);

  // The case the fallback exists for: the request already failed, so sending it
  // to the same model cannot help.
  assert.deepEqual(
    pick(pin, { reason: "retry", failed: { model: { id: pin.primary } } }, find).model,
    { id: pin.fallback },
  );
  // A first request, and a retry that did not reach a model, stay on the primary.
  assert.deepEqual(pick(pin, { reason: "user" }, find).model, { id: pin.primary });
  assert.deepEqual(pick(pin, { reason: "retry", failed: null }, find).model, { id: pin.primary });
  // A continuation stays where it is, so the prompt cache survives.
  const prev = { model: { id: "whatever-answered" }, thinkingLevel: "high" };
  const cont = pick(pin, { reason: "continuation", previous: prev }, find);
  assert.deepEqual(cont.model, { id: "whatever-answered" });
  assert.equal(cont.thinkingLevel, "high");
});

test("an unregistered pin fails loudly, naming the fix", () => {
  const pin = { provider: "claude-code", primary: "nope", fallback: "also-nope" };
  assert.throws(() => pick(pin, { reason: "user" }, () => undefined), /models\.json/);
});
