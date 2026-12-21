import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const cwd = new URL("../", import.meta.url);
const run = (...args) => execFileSync(process.execPath, [tsc, ...args], { cwd, stdio: "inherit" });
const examples = ["company-resolver", "geocoder", "udus.dev"];
const results = examples.map(() => []);
console.log("Node", process.version, process.platform, process.arch);
run("--version");
for (let round = 0; round < 3; round++) {
  for (let index = 0; index < examples.length; index++) {
    const i = (index + round) % examples.length;
    const start = performance.now();
    run(
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--incremental",
      "false",
      "--target",
      "es2022",
      "--module",
      "nodenext",
      "examples/" + examples[i] + ".ts",
    );
    results[i].push(Math.round(performance.now() - start));
  }
}
for (const [i, name] of examples.entries()) {
  const times = results[i];
  console.log(name, times.join(", "), "ms; median", times.toSorted((a, b) => a - b)[1], "ms");
}
