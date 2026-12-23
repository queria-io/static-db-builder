#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import type { Config } from "../core/config.js";
import { checkProject, isProject } from "../core/project.js";
import { buildProject, withHost } from "../project.js";

const usage = "Usage: sdb build [--update] | sdb check | sdb benchmark [name] [--save] [--open]";
const folder = "benchmarks";
const suffix = ".bench.ts";

function open(path: string) {
  const [command, ...args] =
    process.platform === "darwin"
      ? ["open", path]
      : process.platform === "win32"
        ? ["explorer", path]
        : ["xdg-open", path];
  spawn(command, args, { stdio: "ignore", detached: true })
    .on("error", () => console.error("Could not start a browser. Open the file above."))
    .unref();
}

async function runBenchmarks(config: Config, options: string[]) {
  const names = options.filter((o) => !o.startsWith("--"));
  const found = (existsSync(folder) ? await readdir(folder) : [])
    .filter((file) => file.endsWith(suffix))
    .map((file) => file.slice(0, -suffix.length))
    .sort();
  if (!found.length)
    throw Error(`No benchmarks. Write ${folder}/<name>${suffix} with defineBenchmark({ ... })`);
  if (names[0] && !found.includes(names[0]))
    throw Error(`Unknown benchmark ${names[0]}. Found: ${found.join(", ")}`);
  const { compare, printed, runBenchmark, saved } = await import("./benchmark.js");
  const { page } = await import("./benchmark-page.js");
  const { version } = JSON.parse(
    await readFile(new URL("../../package.json", import.meta.url), "utf8"),
  );
  for (const name of names.length ? names : found) {
    const { default: benchmark } = await import(pathToFileURL(`${folder}/${name}${suffix}`).href);
    const report = await runBenchmark(config, benchmark, name);
    const file = `${folder}/${name}.result.json`;
    const text = saved(report, version);
    if (existsSync(file)) report.since = compare(await readFile(file, "utf8"), text);
    console.log(printed(report));
    // Queries and results can be private, so the page stays out of Git with other local files.
    const path = `.sdb/${folder}/${name}.html`;
    await mkdir(`.sdb/${folder}`, { recursive: true });
    await writeFile(path, page(report));
    console.log(`\n${path}`);
    if (options.includes("--save")) {
      await writeFile(file, text);
      console.log(file);
    }
    if (options.includes("--open")) open(path);
  }
}

async function main() {
  const [command, ...options] = process.argv.slice(2);
  const update = command === "build" && options[0] === "--update";
  const accepted =
    command === "benchmark"
      ? options.every((o) => !o.startsWith("-") || o === "--save" || o === "--open") &&
        options.filter((o) => !o.startsWith("-")).length < 2
      : ["build", "check"].includes(command) && options.length === (update ? 1 : 0);
  if (!accepted) throw Error(usage);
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
  const { default: settings } = await import(config.href);
  if (!settings || typeof settings !== "object")
    throw Error("sdb.config.ts must export the settings with export default");
  if (!Object.keys(settings.indexes ?? {}).length)
    throw Error(
      `sdb.config.ts needs indexes with at least one table. Found: ${Object.keys(settings).join(", ")}`,
    );
  const project = isProject(settings);
  if (command === "benchmark") {
    if (!project) throw Error("sdb benchmark needs a config that names columns by string");
    await runBenchmarks(withHost(settings), options);
  } else if (project && command === "check") await checkProject(withHost(settings));
  else if (project) {
    const { count, bytes, output } = await buildProject(settings, { update });
    console.log(`${count} files, ${bytes} bytes\n${output}`);
  } else {
    // Declarations in code use the Parquet tables directly.
    const { build, check } = await import("../build.js");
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
  const own = fileURLToPath(new URL("..", import.meta.url));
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
