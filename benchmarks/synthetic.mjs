import assert from "node:assert/strict";

export default function workloads() {
  return [{
    check({ ratios }) {
      assert.ok(ratios.firstBytes.vsOmitted < 1);
      assert.ok(ratios.fullBytes.vsOmitted < 1);
    },
    name: "skew",
    terms: ["common", "rare", "missing", "common rare"],
    titles: Array.from({ length: 2048 }, (_, i) =>
      (i % 3 ? "common " : "other ") + (i % 97 ? "item " : "rare ") + i),
  }];
}
