import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectConfig as Config, Workload, WorkloadMetric as Metric } from "../core/config.js";
import { limitsOf } from "../core/limits.js";
import type { Overrides } from "../core/overrides.js";
import type { Alternative, EnginePlugin, SearchSetting } from "../core/plugin.js";
import { exploreProject } from "../core/project.js";
import { amount, codeOf, digest, importsOf, json, measure, same } from "./benchmark.js";

type Indexes = Record<string, Record<string, SearchSetting>>;

/** What each number means. Smaller is better for all of them. */
export const metrics: Record<Metric, { label: string; unit: "ms" | "bytes" | "count" | "money"; about: string }> = {
  response: {
    label: "Response",
    unit: "ms",
    about: "Wait plus compute: the estimated time of an operation, weighted by share",
  },
  compute: {
    label: "Compute",
    unit: "ms",
    about: "Time the search code ran on this machine, without the wait for the host",
  },
  wait: {
    label: "Wait",
    unit: "ms",
    about: "Estimated time an operation waits for the host, weighted by share",
  },
  maxWait: { label: "Slowest", unit: "ms", about: "Estimated wait of the slowest query" },
  bytes: { label: "Bytes", unit: "bytes", about: "Bytes an operation reads, weighted by share" },
  maxBytes: { label: "Heaviest", unit: "bytes", about: "Bytes read by the query that reads the most" },
  trips: {
    label: "Round trips",
    unit: "count",
    about: "Requests that had to wait for an earlier one, plus one, weighted by share",
  },
  reads: { label: "Reads", unit: "count", about: "Files and ranges an operation reads, weighted by share" },
  files: { label: "Files", unit: "count", about: "Files in the whole index" },
  size: { label: "Size", unit: "bytes", about: "Bytes of the whole index" },
  requests: { label: "Requests/mo", unit: "count", about: "Reads in a month, from usage.searchesPerMonth" },
  writes: { label: "Writes/mo", unit: "count", about: "Files written in a month, from usage.updatesPerMonth" },
  cost: { label: "Cost/mo", unit: "money", about: "What the host charges in a month, from prices" },
};
export const metricNames = Object.keys(metrics) as Metric[];
export const current = "current";

type Numbers = Partial<Record<Metric, number>>;
export type Candidate = {
  name: string;
  about: string;
  /** What to change in sdb.config.ts to adopt it. */
  edits: { path: string; before: string; after: string; imports: string | null }[];
  metrics?: Numbers;
  /** Wait and bytes of each operation. */
  operations?: Record<string, { wait: number; bytes: number; trips: number }>;
  /** Queries whose results differ from the current settings. */
  changed?: number;
  /** Queries that ended with an error. */
  failed?: number;
  /** A hash of every result. */
  answers?: string;
  /** Why the index could not be built. */
  error?: string;
};
export type Report = {
  name: string;
  source: string;
  /** Changes when the queries or the code of an operation change. */
  workload: string;
  pick: NonNullable<Workload["pick"]>;
  picked: string | null;
  candidates: Candidate[];
};

const defaults = { latencyMs: 50, bytesPerSecond: 20_000_000 };
/** A change must lower the goal by this share. Smaller gains are not worth a setting to maintain. */
const margin = 0.02;
/** Times that the search starts again from the best settings so far. Every candidate is a build. */
const rounds = 3;
const positive = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;
const amountOrZero = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;

function validate(workload: Workload, name: string) {
  const fail = (message: string): never => {
    throw Error(`${name}: ${message}`);
  };
  if (!workload || typeof workload !== "object")
    fail("export the workload with export default defineWorkload({ ... })");
  const known = ["operations", "usage", "network", "prices", "pick"];
  for (const key of Object.keys(workload))
    if (!known.includes(key)) fail(`unknown setting ${key}. Use one of: ${known.join(", ")}`);
  const { operations, usage = {}, network = {}, prices, pick } = workload;
  const entries = Object.entries(operations ?? {});
  if (!entries.length) fail("operations needs at least one entry, such as open: { run, queries }");
  for (const [id, operation] of entries) {
    if (typeof operation?.run !== "function")
      fail(`operations.${id}.run must be a function, such as (db, query) => ...`);
    if (!Array.isArray(operation.queries) || !operation.queries.length)
      fail(`operations.${id}.queries needs at least one query`);
    if (operation.share !== undefined && !positive(operation.share))
      fail(`operations.${id}.share must be a number above 0`);
  }
  for (const [key, value] of Object.entries({ ...usage, ...network }))
    if (value !== undefined && !positive(value)) fail(`${key} must be a number above 0`);
  for (const [key, value] of Object.entries({ ...prices, free: undefined, ...prices?.free }))
    if (value !== undefined && !amountOrZero(value)) fail(`prices: ${key} must be 0 or more`);
  const used = [...(pick ? [pick.minimize] : []), ...Object.keys(pick?.require ?? {})] as Metric[];
  for (const metric of used) {
    if (!metricNames.includes(metric))
      fail(`pick uses unknown metric ${metric}. Use one of: ${metricNames.join(", ")}`);
    const needs =
      metric === "requests"
        ? ["usage.searchesPerMonth"]
        : metric === "writes"
          ? ["usage.updatesPerMonth"]
          : metric === "cost"
            ? ["prices"]
            : [];
    const missing =
      (metric === "requests" && usage.searchesPerMonth === undefined) ||
      (metric === "writes" && usage.updatesPerMonth === undefined) ||
      (metric === "cost" && !prices);
    if (missing) fail(`pick uses ${metric}, which needs ${needs[0]}`);
  }
  for (const [metric, limit] of Object.entries(pick?.require ?? {}))
    if (limit !== current && !Number.isFinite(limit))
      fail(`pick.require.${metric} must be a number or "${current}"`);
}

type Sample = { wait: number; bytes: number; trips: number; reads: number; compute: number };

/** The numbers of one set of settings, from what each operation read. */
export function summarize(
  workload: Workload,
  operations: Record<string, Sample[]>,
  output: { count: number; bytes: number },
): { metrics: Numbers; operations: NonNullable<Candidate["operations"]> } {
  const { usage = {}, prices } = workload;
  const total = Object.keys(operations).reduce((sum, id) => sum + (workload.operations[id].share ?? 1), 0);
  const mean = (samples: Sample[], key: keyof Sample) =>
    samples.reduce((sum, sample) => sum + sample[key], 0) / Math.max(1, samples.length);
  const weighted = (key: keyof Sample) =>
    Object.entries(operations).reduce(
      (sum, [id, samples]) => sum + ((workload.operations[id].share ?? 1) / total) * mean(samples, key),
      0,
    );
  const all = Object.values(operations).flat();
  const round = (value: number, digits = 0) => Number(value.toFixed(digits));
  const requests =
    usage.searchesPerMonth === undefined ? undefined : round(usage.searchesPerMonth * weighted("reads"));
  const writes = usage.updatesPerMonth === undefined ? undefined : round(usage.updatesPerMonth * output.count);
  const stored = output.bytes * (usage.versionsKept ?? 1);
  const charge = (used: number | undefined, free = 0, price = 0) => Math.max(0, (used ?? 0) - free) * price;
  const cost = prices
    ? charge(requests, prices.free?.reads, prices.read) +
      charge(writes, prices.free?.writes, prices.write) +
      charge(stored, prices.free?.storedBytes, prices.storedByte)
    : undefined;
  return {
    metrics: {
      response: round(weighted("wait") + weighted("compute"), 1),
      compute: round(weighted("compute"), 1),
      wait: round(weighted("wait"), 1),
      maxWait: all.length ? round(Math.max(...all.map((s) => s.wait)), 1) : undefined,
      bytes: round(weighted("bytes")),
      maxBytes: all.length ? Math.max(...all.map((s) => s.bytes)) : undefined,
      trips: round(weighted("trips"), 2),
      reads: round(weighted("reads"), 2),
      files: output.count,
      size: output.bytes,
      requests,
      writes,
      cost: cost === undefined ? undefined : round(cost, 2),
    },
    operations: Object.fromEntries(
      Object.entries(operations).map(([id, samples]) => [
        id,
        {
          wait: round(mean(samples, "wait"), 1),
          bytes: round(mean(samples, "bytes")),
          trips: round(mean(samples, "trips"), 2),
        },
      ]),
    ),
  };
}

type Measured = Pick<Candidate, "name" | "metrics" | "changed" | "failed" | "error">;

/** Requirements that a candidate does not meet. Answers must stay the same in every case. */
export function unmet(candidates: readonly Measured[], candidate: Measured, pick: Report["pick"]) {
  if (candidate.error) return ["it could not be built"];
  const base = candidates.find(({ name }) => name === current)?.metrics ?? {};
  return [
    ...(candidate.changed ? [`${candidate.changed} queries return other results`] : []),
    ...(candidate.failed ? [`${candidate.failed} queries failed`] : []),
    ...Object.entries(pick.require ?? {}).flatMap(([metric, limit]) => {
      const value = candidate.metrics?.[metric as Metric];
      const bound = limit === current ? base[metric as Metric] : limit;
      if (value !== undefined && bound !== undefined && value <= bound) return [];
      return [`${metric} is ${value ?? "unknown"}, needs <= ${bound ?? limit}`];
    }),
  ];
}

/**
 * The candidate with the lowest goal among those that meet every requirement. The current
 * settings stay unless a candidate is better by the margin.
 */
export function choose(candidates: readonly Measured[], pick: Report["pick"]) {
  const goal = pick.minimize;
  const passed = candidates.filter(
    (c) => !unmet(candidates, c, pick).length && c.metrics?.[goal] !== undefined,
  );
  const base = passed.find(({ name }) => name === current);
  const [best] = passed
    .filter((c) => c !== base && (!base || c.metrics![goal]! <= base.metrics![goal]! * (1 - margin)))
    .sort((a, b) => a.metrics![goal]! - b.metrics![goal]!);
  return (best ?? base)?.name ?? null;
}

type Variant = { name: string; about: string; indexes: Indexes; tables?: Overrides; filesOf?: Variant };

/** What a variant changes, to tell apart alternatives for the same search or file. */
const targetOf = ({ of, searches = {}, tables = {} }: Alternative) =>
  of ??
  [
    ...Object.entries(searches).flatMap(([table, group]) =>
      Object.keys(group).map((id) => `indexes.${table}.${id}`),
    ),
    ...Object.keys(tables).map((file) => `tables.${file}`),
  ]
    .sort()
    .join(" ");

/**
 * Builds the current settings, asks every plugin for settings that keep the answers, and measures
 * each one on the same rows. Then it builds the best change of each search or file together,
 * because changes share the file limit of the host.
 */
export async function runWorkload(
  config: Config,
  workload: Workload,
  label: string,
  pool: readonly EnginePlugin[],
): Promise<Report> {
  validate(workload, label);
  const pick = workload.pick ?? { minimize: "response" as const };
  const base = config.indexes as Indexes;
  const limits = limitsOf({
    host: config.host,
    path: "data",
    manifest: "manifest.json",
    limits: config.limits,
    pin: { bundled: true },
  });
  const latencyMs = workload.network?.latencyMs ?? config.host.latencyMs ?? defaults.latencyMs;
  const bytesPerSecond = workload.network?.bytesPerSecond ?? defaults.bytesPerSecond;
  const operations = Object.entries(workload.operations);
  const signature = digest(
    operations.map(([id, { run, queries, share }]) => [id, String(run), queries.map(json), share ?? 1]),
  );
  const plugins = new Set<EnginePlugin>([
    ...Object.values(base).flatMap((group) => Object.values(group).map(({ plugin }) => plugin)),
    ...pool,
  ]);
  /** The alternative applied to settings that may already hold earlier changes. */
  const variantOf = (alternative: Alternative, from: Variant): Variant => {
    const indexes = { ...from.indexes };
    for (const [table, group] of Object.entries(alternative.searches ?? {})) {
      for (const id of Object.keys(group))
        if (!Object.hasOwn(base[table] ?? {}, id))
          throw Error(`${alternative.name}: sdb.config.ts has no indexes.${table}.${id}`);
      indexes[table] = { ...indexes[table], ...group };
    }
    const tables = alternative.tables ? { ...from.tables, ...alternative.tables } : from.tables;
    const about = from.name === current ? alternative.about : `${alternative.about}, on top of ${from.name}`;
    // The files of the settings it starts from, or the files those settings read themselves.
    const filesOf = alternative.sameFiles ? from : undefined;
    return { name: alternative.name, about, indexes, tables, filesOf };
  };
  const describe = ({ name, about, indexes, tables }: Variant): Candidate => {
    const edits: Candidate["edits"] = [];
    const imported = Object.values(base).flatMap((g) => Object.values(g).flatMap(importsOf));
    for (const [table, group] of Object.entries(indexes))
      for (const [id, setting] of Object.entries(group)) {
        const before = base[table][id];
        if (same(before, setting)) continue;
        const imports = importsOf(setting).filter((line) => !imported.includes(line));
        edits.push({
          path: `indexes.${table}.${id}`,
          before: codeOf(before),
          after: codeOf(setting),
          imports: imports.join("\n") || null,
        });
      }
    for (const [file, { layout }] of Object.entries(tables ?? {})) {
      const before = config.tables?.[file]?.layout;
      if (json(before) === json(layout)) continue;
      edits.push({
        path: `tables.${file}.layout`,
        before: before ? json(before) : "(not set)",
        after: json(layout),
        imports: null,
      });
    }
    return { name, about, edits };
  };

  let reference: string[][] | undefined;
  const root = await mkdtemp(join(tmpdir(), "sdb-optimize-"));
  // Layout settings that differ from the rules print a warning on every build.
  const warn = console.warn;
  console.warn = (...args) => {
    if (!/^SDB (bucket|layout|directory) override$/.test(String(args[0]))) warn(...args);
  };
  try {
    const first: Variant = { name: current, about: "sdb.config.ts as it is", indexes: base, tables: config.tables };
    const { version, result } = await exploreProject(
      config,
      [first],
      root,
      async (build, output) => {
        const samples: Record<string, Sample[]> = {};
        const values: string[][] = [];
        let failed = 0;
        for (const [id, { run, queries }] of operations) {
          const answers = await measure(build, {
            search: run,
            cases: queries.map((query) => ({ query })),
          }, 3);
          failed += answers.filter((a) => a.error ?? a.laterError).length;
          samples[id] = answers
            .filter((a) => a.error === undefined)
            .map(({ bytes, trips, reads, ms = 0 }) => ({
              bytes,
              trips,
              reads,
              compute: ms,
              wait: trips * latencyMs + (bytes / bytesPerSecond) * 1000,
            }));
          values.push(...answers.map((a) => (a.error === undefined ? a.values : ["error: " + a.error])));
        }
        reference ??= values;
        const changed = values.filter((v, i) => json(v) !== json(reference![i])).length;
        const details = (output as { engines?: Record<string, unknown> }).engines ?? {};
        return { ...summarize(workload, samples, output), changed, failed, answers: digest(values), details };
      },
      async (attempt, release) => {
        type Entry = Candidate & { variant: Variant; details?: Record<string, unknown> };
        const measured: Entry[] = [];
        const add = async (variant: Variant) => {
          // A candidate is a whole build unless it reads the files of the settings it starts from.
          process.stderr.write(`${label}: ${variant.filesOf ? "measuring" : "building"} ${variant.name}\n`);
          const { details, ...numbers } = { details: undefined, ...(await attempt(variant, true)) };
          const entry: Entry = { ...describe(variant), ...numbers, variant, details };
          measured.push(entry);
          // A run can take hours. The numbers of each candidate show as soon as they exist.
          const problems = unmet(measured, entry, { minimize: pick.minimize });
          const shown = (["response", "wait", "bytes", "files"] as const).map(
            (metric) => `${metrics[metric].label.toLowerCase()} ${format(metric, entry.metrics?.[metric])}`,
          );
          process.stderr.write(
            `${label}: ${variant.name}: ${entry.error ? "not built: " + entry.error.split("\n")[0] : [...shown, ...problems].join(", ")}\n`,
          );
          return entry;
        };
        let incumbent = await add(first);
        if (incumbent.error)
          throw Error(`${label}: sdb.config.ts itself does not build: ${incumbent.error}`);
        if (incumbent.failed)
          throw Error(`${label}: ${incumbent.failed} queries fail with sdb.config.ts as it is. Fix them first`);
        const goal = pick.minimize;
        const names = new Set([current]);
        /** Whether a candidate beats the settings it started from by enough to be worth a change. */
        const better = (candidate: Entry, than: Entry) => {
          if (unmet(measured, candidate, pick).length) return false;
          if (unmet(measured, than, pick).length) return true;
          const [value, now] = [candidate.metrics?.[goal], than.metrics?.[goal]];
          return value !== undefined && now !== undefined && value <= now * (1 - margin);
        };
        // Each round starts from the best settings so far, because what a plugin can offer
        // depends on the files of the settings it starts from.
        for (let round = 1; round <= rounds; round++) {
          const from = incumbent;
          const alternatives = [...plugins]
            .flatMap(
              (plugin) =>
                plugin.alternatives?.({
                  searches: from.variant.indexes,
                  built: from.details?.[plugin.name],
                  overrides: from.variant.tables,
                  host: limits,
                }) ?? [],
            )
            .filter(({ name }) => !names.has(name));
          if (!alternatives.length) break;
          // The best change for each search, when it beats the settings of this round.
          const best = new Map<string, { alternative: Alternative; entry: Entry }>();
          for (const alternative of alternatives) {
            if (names.has(alternative.name)) throw Error(`Two alternatives are named ${alternative.name}`);
            names.add(alternative.name);
            const entry = await add(variantOf(alternative, from.variant));
            if (!better(entry, from)) {
              await release(entry.variant);
              continue;
            }
            const key = targetOf(alternative);
            const found = best.get(key);
            if (!found || entry.metrics![goal]! < found.entry.metrics![goal]!) best.set(key, { alternative, entry });
          }
          const winners = [...best.values()];
          if (winners.length > 1) {
            const merged: Alternative = {
              name: round === 1 ? "combined" : "combined-" + round,
              about: "together: " + winners.map(({ alternative }) => alternative.name).join(", "),
              searches: {},
              tables: {},
            };
            merged.sameFiles = winners.every(({ alternative }) => alternative.sameFiles);
            for (const { alternative: { searches = {}, tables = {} } } of winners) {
              for (const [table, group] of Object.entries(searches))
                merged.searches![table] = { ...merged.searches![table], ...group };
              Object.assign(merged.tables!, tables);
            }
            names.add(merged.name);
            winners.push({ alternative: merged, entry: await add(variantOf(merged, from.variant)) });
          }
          for (const { entry } of winners) if (better(entry, incumbent)) incumbent = entry;
          // Only the settings of the next round are read again.
          for (const { variant } of measured) if (variant !== incumbent.variant) await release(variant);
          if (incumbent === from) break;
        }
        const picked = unmet(measured, incumbent, pick).length ? null : incumbent.name;
        return {
          picked,
          candidates: measured.map(({ variant: _, details: __, ...candidate }) => candidate),
        };
      },
    );
    return {
      name: label,
      source: version,
      workload: signature,
      pick,
      ...result,
    };
  } finally {
    console.warn = warn;
    await rm(root, { recursive: true, force: true });
  }
}

/** Times measured on this machine differ from run to run, so the saved file leaves them out. */
const timeless = ({ response: _, compute: __, ...numbers }: Numbers = {}) => numbers;

/** The part to keep in Git. It has no times, so running again gives the same file. */
export function saved({ name: _, candidates, ...rest }: Report, sdb: string) {
  const kept = candidates.map(({ name, about, edits, metrics: numbers, operations, changed, failed, answers, error }) => ({
    name,
    about,
    ...(error ? { error } : { metrics: timeless(numbers), operations, changed, failed, answers }),
    edits: edits.map(({ path, after }) => ({ path, after })),
  }));
  return JSON.stringify({ sdb, ...rest, candidates: kept }, null, 2) + "\n";
}

export function format(metric: Metric, value: number | undefined) {
  if (value === undefined) return "-";
  const { unit } = metrics[metric];
  if (unit === "bytes") return amount("bytes", value);
  if (unit === "ms") return value.toFixed(1) + " ms";
  if (unit === "money") return value.toFixed(2);
  return value.toLocaleString("en-US");
}

export function requirement(pick: Report["pick"]) {
  const limits = Object.entries(pick.require ?? {}).map(([key, limit]) => `${key} <= ${limit}`);
  return `lowest ${pick.minimize}` + (limits.length ? ` where ${limits.join(" and ")}` : "");
}

function editText({ edits }: Pick<Candidate, "edits">) {
  return [
    ...new Set(edits.flatMap(({ imports }) => (imports?.split("\n") ?? []).map((line) => "+ " + line))),
    ...edits.flatMap(({ path, before, after }) => [path, "- " + before, "+ " + after]),
  ].join("\n");
}

export function printed(report: Report) {
  const { pick, picked, candidates } = report;
  const shown = metricNames.filter((m) => candidates.some((c) => c.metrics?.[m] !== undefined));
  const rows = [
    ["", ...shown.map((m) => metrics[m].label)],
    ...candidates.map((c) => [
      c.name + (c.name === picked ? " *" : ""),
      ...(c.error
        ? ["not built: " + c.error.split("\n")[0]]
        : shown.map((m) => format(m, c.metrics?.[m]))),
    ]),
  ];
  const widths = rows[0].map((_, i) =>
    Math.max(...rows.filter((r) => r.length === rows[0].length || !i).map((r) => r[i].length)),
  );
  const lines = rows.map((row) =>
    row
      .map((cell, i) => (i ? cell.padStart(widths[i]) : cell.padEnd(widths[0])))
      .join("  ")
      .trimEnd(),
  );
  const tried = candidates
    .filter((c) => c.name !== current)
    .map((c) => {
      const missed = c.error ? [] : unmet(candidates, c, pick);
      return `  ${c.name}: ${c.about}` + (missed.length ? `. Not chosen: ${missed.join(" and ")}` : "");
    });
  const chosen = candidates.find((c) => c.name === picked);
  const base = candidates[0];
  const byOperation = (c: Candidate) =>
    Object.entries(c.operations ?? {}).map(([id, o]) => {
      const before = base.operations?.[id];
      const from = c !== base && before ? `${before.wait.toFixed(1)} ms -> ` : "";
      return `  ${id}: ${from}${o.wait.toFixed(1)} ms, ${amount("bytes", o.bytes)}, ${o.trips} round trips`;
    });
  const verdict =
    candidates.length === 1
      ? ["No plugin offers other settings for these searches."]
      : !chosen
        ? [`No settings meet: ${requirement(pick)}`]
        : picked === current
          ? [`* The current settings have the ${requirement(pick)}. Nothing to change.`, ...byOperation(base)]
          : [
              `* ${picked} has the ${requirement(pick)}, with the same results for every query.`,
              ...byOperation(chosen),
              "",
              "To use it, edit sdb.config.ts:",
              "",
              editText(chosen),
              "",
              "Then run sdb build, which runs check of sdb.config.ts.",
            ];
  return [
    report.name,
    "",
    ...lines,
    "",
    ...(tried.length ? ["Tried:", ...tried, ""] : []),
    ...verdict,
  ].join("\n");
}
