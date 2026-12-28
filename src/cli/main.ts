#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inspect } from "node:util";
import type { ProjectConfig } from "../core/config.js";
import type { Place } from "../core/deploy.js";
import { buildProject, checkProject, isProject } from "../core/project.js";
import { includedEngines, resolvePlace, resolveProject } from "../project.js";

const usage = `Usage:
  sdb init <folder>                 Make a search page with sample data in a new folder
  sdb build [--update]              Build the files
  sdb check                         Search the files again
  sdb benchmark [name] [--save] [--open]
  sdb optimize [name] [--save]      Measure settings that keep the answers, and suggest the best
  sdb deploy [--update]             Build, upload, check and switch to the new version
  sdb versions upload [--update]    Build, upload and check without switching
  sdb versions deploy <id>          Switch to an uploaded version
  sdb versions compare <id> [<id>]  Search the version in use and another one, or two others
  sdb versions list
  sdb versions prune --keep <n>     Delete all but the newest n versions and those in use
  sdb --help                        Print this list
  sdb --version                     Print the version of static-db-builder`;
/** The lines of one command, or every line for a name that is not a command. */
function usageOf(command: string) {
  const [title, ...lines] = usage.split("\n");
  const own = lines.filter((line) => line.startsWith(`  sdb ${command} `) || line === "  sdb " + command);
  return own.length ? [title, ...own].join("\n") : usage;
}
/** Says which word is wrong before the usage, which alone does not show a typo. */
function wrongUsage(command: string, options: readonly string[]) {
  const [name, sub] = command.split(" ");
  if (usageOf(name) === usage) return `Unknown command ${name}\n\n${usage}`;
  if (usageOf(command) === usage)
    return `${sub === "undefined" ? "sdb versions needs a command" : "Unknown command " + command}\n\n${usageOf(name)}`;
  if (/^versions (deploy|compare)$/.test(command)) {
    const wrong = options.find((option) => !versionId.test(option));
    if (wrong) return `${wrong} is not the ID of a version. sdb versions list shows them, such as 327de512-dd37`;
  }
  const given = options.length ? `cannot be called with ${options.join(" ")}` : "needs more arguments";
  return `sdb ${command} ${given}\n\n${usageOf(command)}`;
}
const packageVersion = async (): Promise<string> =>
  JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")).version;
const folder = "benchmarks";
const suffix = ".bench.ts";
const versionId = /^[0-9a-f]{8}-[0-9a-f]{4}$/;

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

async function runBenchmarks(config: ProjectConfig, options: string[]) {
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
  const version = await packageVersion();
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

async function runWorkloads(config: ProjectConfig, options: string[]) {
  const dir = "workloads";
  const end = ".workload.ts";
  const names = options.filter((o) => !o.startsWith("--"));
  const found = (existsSync(dir) ? await readdir(dir) : [])
    .filter((file) => file.endsWith(end))
    .map((file) => file.slice(0, -end.length))
    .sort();
  if (!found.length)
    throw Error(`No workloads. Write ${dir}/<name>${end} with defineWorkload({ ... })`);
  if (names[0] && !found.includes(names[0]))
    throw Error(`Unknown workload ${names[0]}. Found: ${found.join(", ")}`);
  const { printed, runWorkload, saved } = await import("./optimize.js");
  const pool = await includedEngines();
  const version = await packageVersion();
  for (const name of names.length ? names : found) {
    const { default: workload } = await import(pathToFileURL(`${dir}/${name}${end}`).href);
    const report = await runWorkload(config, workload, name, pool);
    console.log(printed(report));
    if (options.includes("--save")) {
      const file = `${dir}/${name}.result.json`;
      await writeFile(file, saved(report, version));
      console.log("\n" + file);
    }
  }
}

/** Lists or switches the uploaded versions. Works without the source, to go back at any time. */
async function runVersions(place: Place, id?: string) {
  const { deployVersion, listVersions } = await import("../core/deploy.js");
  if (id === undefined) {
    const versions = await listVersions(place);
    if (!versions.length) console.log("No versions. Run sdb deploy");
    for (const { id, uploadedAt, count, bytes, inUse, readable } of versions)
      console.log(
        [
          id,
          uploadedAt.slice(0, 16) + "Z",
          count + " files",
          bytes + " bytes",
          ...(inUse ? ["in use"] : []),
          ...(readable ? [] : ["other searches or columns"]),
        ].join("  "),
      );
    return;
  }
  const switched = await deployVersion(place, id);
  console.log(`switched to ${switched.id}`);
  if (!switched.readable)
    console.log(
      "Only apps built with the searches and columns of that version read it. The current generated file does not.",
    );
}

async function compare(config: ProjectConfig, ids: string[]) {
  const { compareVersions } = await import("../core/deploy.js");
  const { text, problems } = await compareVersions(config, ids);
  console.log(text);
  if (problems.length) console.log(["", "Over the limits of sdb deploy:", ...listed(problems)].join("\n"));
}
const listed = (lines: readonly string[]) => lines.map((line) => "  " + line);

async function prune(place: Place, keep: number) {
  const { pruneVersions } = await import("../core/deploy.js");
  const deleted = await pruneVersions(place, keep);
  for (const id of deleted) console.log(`deleted ${id}`);
  if (!deleted.length) console.log("Nothing to delete");
}

async function upload(config: ProjectConfig, command: string, update: boolean) {
  const { uploadProject } = await import("../core/deploy.js");
  const uploaded = await uploadProject(config, { update });
  const { id, count, bytes, output, needsApp, compared } = uploaded;
  console.log(`uploaded ${id}, ${count} files, ${bytes} bytes`);
  if (command === "deploy" && compared?.problems.length)
    throw Error(
      [
        `Did not switch. ${compared.id} stays in use:`,
        ...listed(compared.problems),
        `To see the answers that changed, run sdb versions compare ${id}`,
        `To switch anyway, run sdb versions deploy ${id}`,
      ].join("\n"),
    );
  if (command === "deploy") {
    await uploaded.deploy();
    console.log(`switched to ${id}`);
  } else {
    if (compared?.problems.length)
      console.log(["Over the limits of sdb deploy:", ...listed(compared.problems)].join("\n"));
    console.log(`To switch, run sdb versions deploy ${id}`);
  }
  if (needsApp)
    console.log(`Deploy the app with ${output}. An app deployed before keeps its own version.`);
}

async function main() {
  const [first, ...rest] = process.argv.slice(2);
  if (!rest.length && (first === "--help" || first === "-h")) return console.log(usage);
  if (first === undefined) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  if (!rest.length && first === "--version") return console.log(await packageVersion());
  const [command, options] =
    first === "versions" ? [`versions ${rest[0]}`, rest.slice(1)] : [first, rest];
  if (["--help", "-h"].includes(options.at(-1) ?? rest.at(-1) ?? "")) {
    const text = usageOf(rest[0] === "--help" || rest[0] === "-h" ? first : command);
    if (text !== usage) return console.log(text);
  }
  if (command === "init") {
    if (options.length !== 1 || options[0].startsWith("-")) throw Error(wrongUsage(command, options));
    const { init } = await import("./init.js");
    console.log(`Made a search page in ${await init(options[0], await packageVersion())}

To open it, run these commands:
${options[0] === "." ? "" : `  cd ${/^[\w./-]+$/.test(options[0]) ? options[0] : JSON.stringify(options[0])}\n`}  npm install
  npm run dev`);
    return;
  }
  const uploads = command === "deploy" || command === "versions upload";
  const update = (command === "build" || uploads) && options[0] === "--update";
  const accepted =
    command === "benchmark"
      ? options.every((o) => !o.startsWith("-") || o === "--save" || o === "--open") &&
        options.filter((o) => !o.startsWith("-")).length < 2
      : command === "optimize"
        ? options.every((o) => !o.startsWith("-") || o === "--save") &&
          options.filter((o) => !o.startsWith("-")).length < 2
        : command === "versions deploy"
        ? options.length === 1 && versionId.test(options[0])
        : command === "versions compare"
        ? [1, 2].includes(options.length) && options.every((o) => versionId.test(o))
        : command === "versions prune"
          ? options.length === 2 && options[0] === "--keep" && /^[1-9]\d{0,5}$/.test(options[1])
          : (uploads || ["build", "check", "versions list"].includes(command)) &&
            options.length === (update ? 1 : 0);
  if (!accepted) throw Error(wrongUsage(command, options));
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
  // Declarations in code hold functions in indexes. Everything else is a project.
  const named =
    settings.plugins || !Object.keys(settings.indexes ?? {}).length || isProject(settings);
  if (!named && (uploads || command === "benchmark" || command === "optimize" || command.startsWith("versions ")))
    throw Error(`sdb ${command} needs a config that names columns by string`);
  if (command === "versions list" || command === "versions deploy")
    return runVersions(await resolvePlace(settings), options[0]);
  if (command === "versions prune")
    return prune(await resolvePlace(settings), Number(options[1]));
  const project = named ? await resolveProject(settings) : null;
  if (project && command === "benchmark") await runBenchmarks(project, options);
  else if (project && command === "optimize") await runWorkloads(project, options);
  else if (project && command === "versions compare") await compare(project, options);
  else if (project && uploads) await upload(project, command, update);
  else if (project && command === "check") await checkProject(project);
  else if (project) {
    const { count, bytes, output } = await buildProject(project, { update });
    console.log(`${count} files, ${bytes} bytes\n${output}`);
  } else {
    // Declarations in code use the Parquet tables directly.
    const { build, check } = await import("../parquet-internals.js");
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
    .filter((line) => !/<anonymous>|\/node_modules\/|Promise\.all \(index/.test(line));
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
