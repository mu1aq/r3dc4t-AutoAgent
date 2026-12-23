/** Authorization is the gate that makes this safe to hand to someone else. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { authState, isAuthorized } from "../src/config.ts";

const win = (start: string, end: string) =>
  ({ client: "X", authorized_by: "a@x", window: { start, end } });

test("now has to be inside the window", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  assert.equal(authState(win("2026-06-01T00:00:00Z", "2026-06-30T00:00:00Z"), now), "ok");
  assert.equal(authState(win("2020-01-01T00:00:00Z", "2020-01-02T00:00:00Z"), now), "expired");
  assert.equal(authState(win("2099-01-01T00:00:00Z", "2099-01-02T00:00:00Z"), now), "not-yet");
});

test("an unreadable window is not a window", () => {
  const now = new Date("2026-06-15T12:00:00Z");
  assert.equal(authState(win("next tuesday", "whenever"), now), "unreadable");
  // end before start is a typo, and a typo in this field must not authorise
  assert.equal(authState(win("2099-01-01T00:00:00Z", "2020-01-01T00:00:00Z"), now), "unreadable");
});

test("an absent record is the case the gate exists for", () => {
  assert.equal(authState(null), "no-record");
  assert.equal(authState({ client: "X" } as any), "no-record");
  assert.equal(authState({ client: "X", authorized_by: "a@x" } as any), "no-record");
  assert.equal(isAuthorized(null), false);
});
