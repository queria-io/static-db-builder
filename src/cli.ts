#!/usr/bin/env node
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { build, check, pull } from "./build.js";

if (
  process.argv.length !== 3 ||
  !["build", "check", "pull", "benchmark"].includes(process.argv[2])
) {
  console.error("Usage: sdb build | sdb check | sdb pull | sdb benchmark");
  process.exitCode = 1;
} else {
  const config = pathToFileURL("sdb.config.ts");
  // Node 24 handles erasable types. Honor projects using tsx for extensionless imports.
  let loader: string | undefined;
  try {
    loader = createRequire(config).resolve("tsx/esm");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") throw error;
  }
  if (loader) await import(pathToFileURL(loader).href);
  const { default: declared, benchmark: comparison } = await import(config.href);
  const settings = typeof declared === "function" ? await declared() : declared;
  if (process.argv[2] === "benchmark") {
    const { benchmark } = await import("./benchmark.js");
    const report = await benchmark(settings, comparison);
    console.log(JSON.stringify(report));
    if (!report.candidates.every((c) => c.passed)) process.exitCode = 1;
  } else if (process.argv[2] === "pull") await pull(settings);
  else if (process.argv[2] === "check") await check(settings);
  else {
    const { count, bytes } = await build(settings);
    console.log(`${count} files, ${bytes} bytes`);
  }
}
