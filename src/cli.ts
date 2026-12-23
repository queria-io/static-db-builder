#!/usr/bin/env node
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { buildProject, checkProject, isProject } from "./project.js";

async function main() {
  const [command, ...options] = process.argv.slice(2);
  const update = command === "build" && options[0] === "--update";
  if (!["build", "check", "benchmark"].includes(command) || options.length !== (update ? 1 : 0))
    throw Error("Usage: sdb build [--update] | sdb check | sdb benchmark");
  const config = pathToFileURL("sdb.config.ts");
  if (!existsSync(config))
    throw Error(`No sdb.config.ts in ${process.cwd()}. Run sdb in the directory that has it.`);
  // Node 24 handles erasable types. Honor projects using tsx for extensionless imports.
  let loader: string | undefined;
  try {
    loader = createRequire(config).resolve("tsx/esm");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "MODULE_NOT_FOUND") throw error;
  }
  if (loader) await import(pathToFileURL(loader).href);
  const { default: settings, benchmark: comparison } = await import(config.href);
  if (!settings || typeof settings !== "object")
    throw Error("sdb.config.ts must export the settings with export default");
  if (command !== "benchmark" && !Object.keys(settings.indexes ?? {}).length)
    throw Error(
      `sdb.config.ts needs indexes with at least one table. Found: ${Object.keys(settings).join(", ")}`,
    );
  const project = isProject(settings);
  if (command === "benchmark") {
    if (project)
      throw Error("sdb benchmark compares text engines declared in code. See the README.");
    const { benchmark } = await import("./benchmark.js");
    const report = await benchmark(settings, comparison);
    console.log(JSON.stringify(report));
    if (!report.candidates.every((c) => c.passed)) process.exitCode = 1;
  } else if (project && command === "check") await checkProject(settings);
  else if (project) {
    const { count, bytes, output } = await buildProject(settings, { update });
    console.log(`${count} files, ${bytes} bytes\n${output}`);
  } else {
    // Declarations in code use the Parquet tables directly.
    const { build, check } = await import("./build.js");
    if (command === "check") await check(settings);
    else {
      if (update) throw Error("--update applies to configs that name columns by string");
      const { count, bytes } = await build(settings);
      console.log(`${count} files, ${bytes} bytes`);
    }
  }
}

/**
 * The message says what to change. Frames inside SDB would point readers, including coding
 * agents, at files they should not edit, so only frames of the project are printed.
 */
function explain(error: unknown): string {
  if (!(error instanceof Error)) return inspect(error);
  const { message, stack = "", cause } = error;
  // Other classes, such as TypeError, may come from a defect in SDB. Keep everything.
  const failed = (error as NodeJS.ErrnoException).code === "ERR_ASSERTION";
  if (error.constructor !== Error && !failed) return inspect(error);
  const own = fileURLToPath(new URL(".", import.meta.url));
  const frames = stack
    .split("\n")
    .filter((line) => /^ +at /.test(line) && !line.includes(own) && !/\(?node:/.test(line))
    .filter((line) => !line.includes("<anonymous>") && !line.includes("/node_modules/"));
  return [
    "Error: " + message,
    ...frames,
    ...(cause === undefined ? [] : ["Caused by: " + explain(cause)]),
  ].join("\n");
}

main().catch((error) => {
  console.error(explain(error));
  process.exitCode = 1;
});
