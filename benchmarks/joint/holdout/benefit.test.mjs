import assert from "node:assert/strict";
import test from "node:test";
import { bin, fit, reopen } from "./benefit.mjs";
import { lookup, run, split } from "../reader.mjs";

test("group by observable posting and deferred waves", () => {
  assert.equal(bin(32, 32, 6), "0/1");
  assert.equal(bin(96, 32, 7), "1/2");
  assert.equal(bin(97, 32, 1), "2/1");
  assert.equal(bin(97, 0, 1), null);
});

test("require distinct support and positive net savings on both links", () => {
  const pair = { hash: "a", key: "2/1", hard: { h1: 8, h2: 5 }, complete: { h1: 3, h2: 4 } };
  assert.ok(!reopen(undefined));
  assert.ok(!reopen(fit([pair, pair])["2/1"]));
  const good = fit([pair, { ...pair, hash: "b" }])["2/1"];
  assert.deepEqual(good, { draws: 2, texts: 2, h1: 5, h2: 1 });
  assert.ok(reopen(good));
  const tie = fit([pair, { ...pair, hash: "b", complete: { h1: 4, h2: 6 } }])["2/1"];
  assert.ok(!reopen(tie));
  assert.ok(!reopen({ ...good, h1: -1 }));
});

test("expected policy can override the wave rule and detect a deferred missing key", async () => {
  const keys = [1, 2, 3, 4, 5, 6, 7];
  for (const decision of [true, false]) {
    const state = { partial: 0, extra: 0, cap: true, adaptive: !decision,
      decide(...args) {
        assert.equal(bin(...args), "1/1");
        return decision;
      } };
    const entries = await run(state, () => lookup(async (wanted, pending) => {
      const groups = new Map(wanted.map(k => [k, [k]]));
      split(groups, pending);
      return [...groups.keys()].filter(k => k !== 7).map(() => ({ df: 33 }));
    }, keys, 32));
    assert.equal(entries.length, decision ? 0 : 6);
    assert.equal(state.extra, Number(decision));
  }
});
