import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { waves } from "./check.js";
import { bindClient } from "./client-core.js";
import type { Benchmark, Config, Metric } from "./config.js";
import type { SearchSetting } from "./plugin.js";
import { tryProject } from "./project.js";
import { local } from "./queries.js";
import type { Build } from "./run.js";
import { prefix } from "./target.js";

/** What each number means, and which direction is better. */
export const metrics: Record<Metric, { label: string; better: "more" | "less"; about: string }> = {
  correct: { label: "Correct", better: "more", about: "Cases that returned every expected value" },
  first: { label: "First hit", better: "more", about: "Cases whose first result was expected" },
  failed: { label: "Failed", better: "less", about: "Searches that ended with an error" },
  bytes: {
    label: "First search",
    better: "less",
    about:
      "Mean bytes read by the first search of a client, including code it loads but not the manifest",
  },
  nextBytes: {
    label: "Next search",
    better: "less",
    about: "Mean bytes read by the search after that, without files already read",
  },
  reads: { label: "Reads", better: "less", about: "Mean requests of a first search" },
  trips: {
    label: "Round trips",
    better: "less",
    about: "Mean requests that had to wait for an earlier one, plus one",
  },
  files: { label: "Files", better: "less", about: "Files in the whole index" },
  size: { label: "Size", better: "less", about: "Bytes of the whole index" },
};
export const metricNames = Object.keys(metrics) as Metric[];

/** The candidate built from sdb.config.ts as it is. */
export const current = "current";

export type Answer = {
  /** JSON text of each returned value. */
  values: string[];
  correct: boolean | null;
  first: boolean | null;
  bytes: number;
  /** null when the next search failed. */
  nextBytes: number | null;
  reads: number;
  trips: number;
  error?: string;
};
export type Edit = { path: string; before: string | null; after: string; imports: string | null };
export type Candidate = {
  name: string;
  /** Code of every search, by path. */
  searches: Record<string, string>;
  /** What to change in sdb.config.ts to adopt it. */
  edits: Edit[];
  metrics?: Partial<Record<Metric, number>>;
  answers?: Answer[];
  /** Why the index could not be built. */
  error?: string;
};
export type Report = {
  name: string;
  source: string;
  /** Changes when the cases or the search function change. */
  workload: string;
  cases: { query: unknown; expected: string[] | null }[];
  pick: Benchmark["pick"] | null;
  picked: string | null;
  candidates: Candidate[];
};

type Indexes = Record<string, Record<string, SearchSetting>>;

// BIGINT columns return bigint, while cases usually hold numbers.
const json = (value: unknown) =>
  JSON.stringify(value, (_, v) =>
    typeof v !== "bigint" ? v : Number.isSafeInteger(Number(v)) ? Number(v) : String(v),
  ) ?? "null";
/** Settings without code cannot be compared, so they count as different. */
const same = (a: SearchSetting, b: SearchSetting) =>
  a === b || (a.code !== undefined && a.code.text === b.code?.text && importOf(a) === importOf(b));
const codeOf = ({ code, plugin }: SearchSetting) =>
  code?.text ?? `${plugin.name}(...) // copy it from the benchmark file`;
const importOf = ({ code }: SearchSetting) =>
  code ? `import { ${code.name} } from ${JSON.stringify(code.module)}` : null;

function validate(benchmark: Benchmark, name: string) {
  const fail = (message: string) => {
    throw Error(`${name}: ${message}`);
  };
  if (!benchmark || typeof benchmark !== "object")
    fail("export the benchmark with export default defineBenchmark({ ... })");
  const known = ["search", "cases", "candidates", "pick"];
  for (const key of Object.keys(benchmark))
    if (!known.includes(key)) fail(`unknown setting ${key}. Use one of: ${known.join(", ")}`);
  const { search, cases, candidates, pick } = benchmark;
  if (typeof search !== "function") fail("search must be a function, such as (db, query) => ...");
  if (!Array.isArray(cases) || !cases.length) fail("cases needs at least one { query, expected }");
  for (const [i, c] of cases.entries()) {
    if (!c || !Object.hasOwn(c, "query")) fail(`cases[${i}] needs query`);
    if (c.expected !== undefined && !Array.isArray(c.expected))
      fail(`cases[${i}].expected must be an array`);
  }
  if (!Object.keys(candidates ?? {}).length) fail("candidates needs at least one entry");
  if (Object.hasOwn(candidates, current))
    fail(`rename the candidate "${current}". That name is the settings in sdb.config.ts`);
  if (!pick) return;
  const goals = [pick.minimize, pick.maximize].filter((m) => m !== undefined);
  if (goals.length !== 1) fail("pick needs either minimize or maximize");
  const used = [...goals, ...Object.keys(pick.require ?? {})] as Metric[];
  for (const metric of used) {
    if (!metricNames.includes(metric))
      fail(`pick uses unknown metric ${metric}. Use one of: ${metricNames.join(", ")}`);
    if (["correct", "first"].includes(metric) && !cases.some((c) => c.expected?.length))
      fail(`pick uses ${metric}, but no case has expected values`);
  }
  for (const [metric, limit] of Object.entries(pick.require ?? {}))
    if (limit !== current && !Number.isFinite(limit))
      fail(`pick.require.${metric} must be a number or "${current}"`);
}

const required = (pick: NonNullable<Benchmark["pick"]>) =>
  Object.entries({ failed: current, ...pick.require }) as [Metric, number | "current"][];

/** The best candidate that meets every requirement. A tie keeps the current settings. */
export function choose(
  candidates: readonly Pick<Candidate, "name" | "metrics">[],
  pick: NonNullable<Benchmark["pick"]>,
) {
  const base = candidates.find(({ name }) => name === current)?.metrics ?? {};
  const goal = (pick.minimize ?? pick.maximize)!;
  const sign = pick.minimize ? 1 : -1;
  const passed = candidates.filter(({ metrics: found }) =>
    required(pick).every(([metric, limit]) => {
      const value = found?.[metric];
      const bound = limit === current ? base[metric] : limit;
      if (value === undefined || bound === undefined) return false;
      return metrics[metric].better === "more" ? value >= bound : value <= bound;
    }),
  );
  const ranked = passed
    .filter(({ metrics: found }) => found?.[goal] !== undefined)
    .sort(
      (a, b) =>
        sign * (a.metrics![goal]! - b.metrics![goal]!) ||
        Number(b.name === current) - Number(a.name === current),
    );
  return ranked[0]?.name ?? null;
}

async function measure(build: Build<unknown>, { cases, search }: Benchmark): Promise<Answer[]> {
  const { destination } = build;
  const directory = resolve(build.outDir, prefix(destination));
  const manifest = JSON.parse(await readFile(join(directory, destination.manifest), "utf8"));
  const files = local(directory, destination);
  const answers: Answer[] = [];
  for (const [i, { query, expected }] of cases.entries()) {
    let bytes = 0;
    // A browser keeps files it has read, so the next search does not read them again.
    const seen = new Set<string>();
    const count = (key: string, size: number) => {
      if (seen.has(key)) return;
      seen.add(key);
      bytes += size;
    };
    let db: unknown;
    const run = async (at: number) => {
      const result = await search(db, cases[at].query);
      if (!Array.isArray(result))
        throw Error("search must return an array, such as hits.map((hit) => hit.row.id)");
      // Searches differ in what they return, such as rows or { row }.
      if (result.includes(undefined))
        throw Error("search returned undefined. Read the value from what this search returns");
      return result.map(json);
    };
    try {
      const { answer, stages, reads } = await waves(
        async (_read, _once, fetchFile) => {
          db = await bindClient(
            build,
            {
              manifest,
              files: (path) =>
                fetchFile(async () => {
                  const data = await files(path);
                  count(path, data?.byteLength ?? 0);
                  return data;
                }),
              range: (path, start, length) =>
                fetchFile(async () => {
                  const data = await files.range!(path, start, length);
                  count(`${path}:${start}:${length}`, data.byteLength);
                  return data;
                }),
            },
            build.fallback,
          );
          return run(i);
        },
        async () => [],
      );
      const first = bytes;
      const next = await run((i + 1) % cases.length).then(
        () => bytes - first,
        () => null,
      );
      const wanted = expected?.map(json);
      answers.push({
        values: answer,
        correct: wanted
          ? wanted.length
            ? wanted.every((value) => answer.includes(value))
            : !answer.length
          : null,
        first: wanted?.length ? wanted.includes(answer[0]) : null,
        bytes: first,
        nextBytes: next,
        reads,
        trips: stages,
      });
    } catch (error) {
      if (/^search must return/.test((error as Error).message)) throw error;
      const failed = { correct: expected ? false : null, first: expected?.length ? false : null };
      answers.push({
        values: [],
        ...failed,
        bytes: 0,
        nextBytes: null,
        reads: 0,
        trips: 0,
        error: (error as Error).message,
      });
    }
  }
  return answers;
}

function summarize(answers: Answer[], { count, bytes }: { count: number; bytes: number }) {
  const ran = answers.filter((a) => a.error === undefined);
  const mean = (key: "bytes" | "nextBytes" | "reads" | "trips", digits = 0) => {
    const values = ran.map((a) => a[key]).filter((value) => value !== null);
    return values.length
      ? Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(digits))
      : undefined;
  };
  const total = (key: "correct" | "first") =>
    answers.some((a) => a[key] !== null) ? answers.filter((a) => a[key]).length : undefined;
  return {
    correct: total("correct"),
    first: total("first"),
    failed: answers.length - ran.length,
    bytes: mean("bytes"),
    nextBytes: mean("nextBytes"),
    reads: mean("reads", 2),
    trips: mean("trips", 2),
    files: count,
    size: bytes,
  };
}

/** Builds the current settings and every candidate from the same rows, and searches each one. */
export async function runBenchmark(
  config: Config,
  benchmark: Benchmark,
  name: string,
): Promise<Report> {
  validate(benchmark, name);
  const { cases, pick, candidates } = benchmark;
  const base = config.indexes as Indexes;
  const variants = [
    { name: current, indexes: base },
    ...Object.entries(candidates as Record<string, Indexes>).map(([name, changes]) => {
      const indexes = { ...base };
      for (const [table, searches] of Object.entries(changes))
        indexes[table] = { ...base[table], ...searches };
      return { name, indexes };
    }),
  ];
  const describe = ({ name, indexes }: (typeof variants)[number]): Candidate => {
    const searches: Candidate["searches"] = {};
    const edits: Edit[] = [];
    for (const [table, group] of Object.entries(indexes))
      for (const [id, setting] of Object.entries(group)) {
        const path = `indexes.${table}.${id}`;
        const before = base[table]?.[id];
        searches[path] = codeOf(setting);
        if (before && same(before, setting)) continue;
        const imports = importOf(setting);
        const imported = Object.values(base).some((g) =>
          Object.values(g).some((s) => importOf(s) === imports),
        );
        edits.push({
          path,
          before: before ? codeOf(before) : null,
          after: codeOf(setting),
          imports: imported ? null : imports,
        });
      }
    return { name, searches, edits };
  };
  const root = await mkdtemp(join(tmpdir(), "sdb-benchmark-"));
  try {
    const { version, results } = await tryProject(config, variants, root, async (build, output) => {
      const answers = await measure(build, benchmark);
      return { answers, metrics: summarize(answers, output) };
    });
    const measured = variants.map((variant, i) => ({ ...describe(variant), ...results[i] }));
    const failed = measured[0].error;
    if (failed) throw Error(`${name}: sdb.config.ts itself does not build: ${failed}`);
    return {
      name,
      source: version,
      workload: createHash("sha256")
        .update(json([cases, String(benchmark.search)]))
        .digest("hex")
        .slice(0, 16),
      cases: cases.map(({ query, expected }) => ({
        query: JSON.parse(json(query)),
        expected: expected?.map(json) ?? null,
      })),
      pick: pick ?? null,
      picked: pick ? choose(measured, pick) : null,
      candidates: measured,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The part to keep in Git. It has no times, so running again gives the same file. */
export function saved({ name: _, cases, candidates, ...rest }: Report, sdb: string) {
  const kept = candidates.map(({ name, searches, metrics, error }) => ({
    name,
    ...(error ? { error } : { metrics }),
    searches,
  }));
  return JSON.stringify({ sdb, ...rest, cases: cases.length, candidates: kept }, null, 2) + "\n";
}

export function format(metric: Metric, value: number | undefined, cases = 0) {
  if (value === undefined) return "-";
  if (metric === "correct" || metric === "first") return `${value}/${cases}`;
  if (!["bytes", "nextBytes", "size"].includes(metric)) return value.toLocaleString("en-US");
  if (value < 1024) return value + " B";
  if (value < 1024 ** 2) return (value / 1024).toFixed(1) + " KiB";
  return (value / 1024 ** 2).toFixed(1) + " MiB";
}

/** Cases that each quality metric counts. */
export function graded({ cases }: Report, metric: Metric) {
  return cases.filter((c) => (metric === "first" ? c.expected?.length : c.expected)).length;
}

export function requirement(pick: NonNullable<Report["pick"]>) {
  const goal = pick.minimize ? "lowest " + pick.minimize : "highest " + pick.maximize;
  const limits = required(pick).map(([key, limit]) => {
    const { better } = metrics[key];
    return `${key} ${better === "more" ? ">=" : "<="} ${limit}`;
  });
  return `${goal} where ${limits.join(" and ")}`;
}

export function editText({ edits }: Pick<Candidate, "edits">) {
  return [
    ...new Set(edits.flatMap(({ imports }) => (imports ? ["+ " + imports] : []))),
    ...edits.flatMap(({ path, before, after }) => [
      path,
      ...(before === null ? [] : ["- " + before]),
      "+ " + after,
    ]),
  ].join("\n");
}

export function printed(report: Report) {
  const rows = [
    ["", ...metricNames.map((m) => metrics[m].label)],
    ...report.candidates.map((c) => [
      c.name + (c.name === report.picked ? " *" : ""),
      ...(c.error
        ? ["not built: " + c.error.split("\n")[0]]
        : metricNames.map((m) => format(m, c.metrics?.[m], graded(report, m)))),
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
  const failed = report.candidates.flatMap(({ name, answers = [] }) => {
    const errors = answers.filter((a) => a.error);
    return errors.length
      ? [`${name}: ${errors.length} searches failed, such as: ${errors[0].error}`]
      : [];
  });
  const { pick, picked } = report;
  const chosen = report.candidates.find((c) => c.name === picked);
  const verdict = !pick
    ? ["Add pick to the benchmark to choose a candidate by its numbers."]
    : !chosen
      ? [`No candidate meets: ${requirement(pick)}`]
      : picked === current
        ? [`* The current settings have the ${requirement(pick)}. Nothing to change.`]
        : [
            `* ${picked} has the ${requirement(pick)}. To use it, edit sdb.config.ts:`,
            "",
            editText(chosen),
            "",
            "Then run sdb build, and type-check code that uses the changed searches.",
          ];
  return [report.name, "", ...lines, "", ...failed, ...verdict].join("\n");
}
