#!/usr/bin/env node
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { buildProject, checkProject, isProject } from "./project.js";

const [command, ...options] = process.argv.slice(2);
const update = command === "build" && options[0] === "--update";
if (!["build", "check", "benchmark"].includes(command) || options.length !== (update ? 1 : 0)) {
  console.error("Usage: sdb build [--update] | sdb check | sdb benchmark");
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
  const { default: settings, benchmark: comparison } = await import(config.href);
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
