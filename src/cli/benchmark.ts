import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { waves } from "../core/check.js";
import { bindClient } from "../core/client.js";
import type { Benchmark, Metric, ProjectConfig as Config } from "../core/config.js";
import type { SearchSetting } from "../core/plugin.js";
import { tryProject } from "../core/project.js";
import { local } from "../core/queries.js";
import type { Build } from "../core/run.js";
import { prefix } from "../core/host.js";

/** What each number means, and which direction is better. */
export const metrics: Record<Metric, { label: string; better: "more" | "less"; about: string }> = {
  correct: {
    label: "Correct",
    better: "more",
    about: "Cases that returned what match and expected ask for",
  },
  first: { label: "First hit", better: "more", about: "Cases whose first result was expected" },
  regressions: {
    label: "Regressions",
    better: "less",
    about: "Cases that are correct with the current settings but not with these",
  },
  failed: {
    label: "Failed",
    better: "less",
    about: "Cases that ended with an error, in a new client or after another search",
  },
  bytes: {
    label: "First search",
    better: "less",
    about:
      "Mean bytes read by the first search of a client, including code it loads but not the manifest",
  },
  maxBytes: {
    label: "Heaviest",
    better: "less",
    about: "Bytes read by the first search of a client that reads the most",
  },
  nextBytes: {
    label: "Next search",
    better: "less",
    about: "Mean bytes read by the search after that, without files already read",
  },
  reads: {
    label: "Reads",
    better: "less",
    about: "Mean files and ranges read by a first search. The same one counts once",
  },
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
  /** Time the search ran on this machine, with files read from the local disk. */
  ms?: number;
  error?: string;
  /** The search worked in a new client, but failed after another search. */
  laterError?: string;
};
export type Edit = {
  path: string;
  before: string;
  after: string;
  /** Code to paste, or null when the plugin does not describe it. */
  code: string | null;
  imports: string | null;
};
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
  /** Changes when the cases or the text of the search function change. */
  workload: string;
  match: Match;
  cases: { query: unknown; expected: string[] | null }[];
  pick: Benchmark["pick"] | null;
  picked: string | null;
  candidates: Candidate[];
  /** What differs from the saved result. */
  since?: { notes: string[]; changes: string[] };
};
type Match = NonNullable<Benchmark["match"]>;
const matches: Match[] = ["contains", "set", "order"];
export const digest = (value: unknown) =>
  createHash("sha256").update(json(value)).digest("hex").slice(0, 16);

type Indexes = Record<string, Record<string, SearchSetting>>;

// BIGINT columns return bigint, while cases usually hold numbers.
export const json = (value: unknown) =>
  JSON.stringify(value, (_, v) =>
    v instanceof Uint8Array
      ? Buffer.from(v).toString("base64")
      : typeof v !== "bigint"
        ? v
        : Number.isSafeInteger(Number(v))
          ? Number(v)
          : String(v),
  ) ?? "null";
/** Settings without code cannot be compared, so they count as different. */
export const same = (a: SearchSetting, b: SearchSetting) =>
  a === b ||
  (a.code !== undefined && a.code.text === b.code?.text && `${importsOf(a)}` === `${importsOf(b)}`);
export const codeOf = ({ code, plugin }: SearchSetting) =>
  code?.text ?? `${plugin.name}(...) // copy it from the benchmark file`;
export const importsOf = ({ code }: SearchSetting) =>
  code
    ? [code, ...(code.uses ?? [])].map(
        ({ name, module }) => `import { ${name} } from ${JSON.stringify(module)}`,
      )
    : [];

function validate(benchmark: Benchmark, name: string) {
  const fail = (message: string) => {
    throw Error(`${name}: ${message}`);
  };
  if (!benchmark || typeof benchmark !== "object")
    fail("export the benchmark with export default defineBenchmark({ ... })");
  const known = ["search", "cases", "match", "candidates", "pick"];
  for (const key of Object.keys(benchmark))
    if (!known.includes(key)) fail(`unknown setting ${key}. Use one of: ${known.join(", ")}`);
  const { search, cases, match, candidates, pick } = benchmark;
  if (typeof search !== "function") fail("search must be a function, such as (db, query) => ...");
  if (!Array.isArray(cases) || !cases.length) fail("cases needs at least one { query, expected }");
  for (const [i, c] of cases.entries()) {
    if (!c || !Object.hasOwn(c, "query")) fail(`cases[${i}] needs query`);
    if (c.expected !== undefined && !Array.isArray(c.expected))
      fail(`cases[${i}].expected must be an array`);
  }
  if (match !== undefined && !matches.includes(match))
    fail(`unknown match ${match}. Use one of: ${matches.join(", ")}`);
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
    if (
      ["correct", "first", "regressions"].includes(metric) &&
      !cases.some((c) => c.expected?.length)
    )
      fail(`pick uses ${metric}, but no case has expected values`);
  }
  for (const [metric, limit] of Object.entries(pick.require ?? {}))
    if (limit !== current && !Number.isFinite(limit))
      fail(`pick.require.${metric} must be a number or "${current}"`);
}

const required = (pick: NonNullable<Benchmark["pick"]>) =>
  Object.entries({ failed: current, ...pick.require }) as [Metric, number | "current"][];

type Measured = Pick<Candidate, "name" | "metrics">;

/** Requirements that a candidate does not meet, such as "failed is 4, needs <= 0". */
export function unmet(
  candidates: readonly Measured[],
  candidate: Measured,
  pick: NonNullable<Benchmark["pick"]>,
) {
  const base = candidates.find(({ name }) => name === current)?.metrics ?? {};
  return required(pick).flatMap(([metric, limit]) => {
    const value = candidate.metrics?.[metric];
    const bound = limit === current ? base[metric] : limit;
    const more = metrics[metric].better === "more";
    if (value !== undefined && bound !== undefined && (more ? value >= bound : value <= bound))
      return [];
    return [`${metric} is ${value ?? "unknown"}, needs ${more ? ">=" : "<="} ${bound ?? limit}`];
  });
}

/** The best candidate that meets every requirement. A tie keeps the current settings. */
export function choose(candidates: readonly Measured[], pick: NonNullable<Benchmark["pick"]>) {
  const goal = (pick.minimize ?? pick.maximize)!;
  const sign = pick.minimize ? 1 : -1;
  const passed = candidates.filter((candidate) => !unmet(candidates, candidate, pick).length);
  const ranked = passed
    .filter(({ metrics: found }) => found?.[goal] !== undefined)
    .sort(
      (a, b) =>
        sign * (a.metrics![goal]! - b.metrics![goal]!) ||
        Number(b.name === current) - Number(a.name === current),
    );
  return ranked[0]?.name ?? null;
}

function grade(values: string[], expected: string[], match: Match) {
  if (!expected.length) return !values.length;
  if (match === "order") return json(values) === json(expected);
  const contains = expected.every((value) => values.includes(value));
  return contains && (match === "contains" || values.every((value) => expected.includes(value)));
}

export async function measure(
  build: Build<unknown>,
  { cases, search, match = "contains" }: Pick<Benchmark, "cases" | "search" | "match">,
  /** How many times to run each search for its time. The shortest one is kept. */
  timed = 1,
): Promise<Answer[]> {
  const { destination } = build;
  const directory = resolve(build.outDir, prefix(destination));
  const manifest = JSON.parse(await readFile(join(directory, destination.manifest), "utf8"));
  const files = local(directory, destination);
  const answers: Answer[] = [];
  const later = new Map<number, string>();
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
      // A search that changes its query must not change what later searches get.
      const result = await search(db, structuredClone(cases[at].query));
      if (!Array.isArray(result))
        throw Error("search must return an array, such as hits.map((hit) => hit.row.id)");
      // Searches differ in what they return, such as rows or { row }.
      if (result.includes(undefined))
        throw Error("search returned undefined. Read the value from what this search returns");
      return result.map(json);
    };
    // The next case again, now on a client that has already searched.
    const following = (i + 1) % cases.length;
    const follow = (before: number) =>
      run(following).then(
        () => bytes - before,
        (error) => {
          later.set(following, error.message);
          return null;
        },
      );
    try {
      const once = async () => {
        const started = performance.now();
        const result = await waves(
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
        return { ...result, ms: performance.now() - started };
      };
      const { answer, stages, ms: firstMs } = await once();
      const first = bytes;
      const reads = seen.size;
      // Other work on this machine only makes a run longer, so the shortest run is the closest.
      let ms = firstMs;
      for (let n = 1; n < timed; n++) ms = Math.min(ms, (await once()).ms);
      const next = await follow(first);
      const wanted = expected?.map(json);
      answers.push({
        values: answer,
        correct: wanted ? grade(answer, wanted, match) : null,
        first: wanted?.length ? wanted.includes(answer[0]) : null,
        bytes: first,
        nextBytes: next,
        reads,
        trips: stages,
        ms,
      });
    } catch (error) {
      if (/^search must return/.test((error as Error).message)) throw error;
      if (db) await follow(bytes);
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
  for (const [i, message] of later) if (!answers[i].error) answers[i].laterError = message;
  return answers;
}

function summarize(
  answers: Answer[],
  base: Answer[],
  { count, bytes }: { count: number; bytes: number },
) {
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
    regressions: base.some((a) => a.correct !== null)
      ? answers.filter((a, i) => base[i].correct && !a.correct).length
      : undefined,
    failed: answers.filter((a) => a.error ?? a.laterError).length,
    bytes: mean("bytes"),
    maxBytes: ran.length ? Math.max(...ran.map((a) => a.bytes)) : undefined,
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
  label: string,
): Promise<Report> {
  validate(benchmark, label);
  const { pick, candidates, match = "contains" } = benchmark;
  // Describe the cases before running anything.
  const cases = benchmark.cases.map(({ query, expected }) => ({
    query: JSON.parse(json(query)),
    expected: expected?.map(json) ?? null,
  }));
  const workload = digest([cases, String(benchmark.search)]);
  const base = config.indexes as Indexes;
  const variants = [
    { name: current, indexes: base },
    ...Object.entries(candidates as Record<string, Indexes>).map(([name, changes]) => {
      const indexes = { ...base };
      for (const [table, searches] of Object.entries(changes)) {
        const unknown = (path: string, found: object) =>
          Error(
            `${label}: ${name}: sdb.config.ts has no ${path}. Found: ${Object.keys(found).join(", ")}`,
          );
        if (!Object.hasOwn(base, table)) throw unknown(`indexes.${table}`, base);
        for (const id of Object.keys(searches))
          if (!Object.hasOwn(base[table], id)) throw unknown(`indexes.${table}.${id}`, base[table]);
        indexes[table] = { ...base[table], ...searches };
      }
      return { name, indexes };
    }),
  ];
  const describe = ({ name, indexes }: (typeof variants)[number]): Candidate => {
    const searches: Candidate["searches"] = {};
    const edits: Edit[] = [];
    for (const [table, group] of Object.entries(indexes))
      for (const [id, setting] of Object.entries(group)) {
        const path = `indexes.${table}.${id}`;
        const before = base[table][id];
        searches[path] = codeOf(setting);
        if (same(before, setting)) continue;
        const imported = Object.values(base).flatMap((g) => Object.values(g).flatMap(importsOf));
        const imports = importsOf(setting).filter((line) => !imported.includes(line));
        edits.push({
          path,
          before: codeOf(before),
          after: codeOf(setting),
          code: setting.code?.text ?? null,
          imports: imports.join("\n") || null,
        });
      }
    return { name, searches, edits };
  };
  let reference: Answer[] | undefined;
  const root = await mkdtemp(join(tmpdir(), "sdb-benchmark-"));
  try {
    const { version, results } = await tryProject(config, variants, root, async (build, output) => {
      const answers = await measure(build, benchmark);
      // The current settings are built first.
      reference ??= answers;
      return { answers, metrics: summarize(answers, reference, output) };
    });
    const measured = variants.map((variant, i) => ({ ...describe(variant), ...results[i] }));
    const failed = measured[0].error;
    if (failed) throw Error(`${label}: sdb.config.ts itself does not build: ${failed}`);
    return {
      name: label,
      source: version,
      workload,
      match,
      cases,
      pick: pick ?? null,
      picked: pick ? choose(measured, pick) : null,
      candidates: measured,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The part to keep in Git. It has no times, so running again gives the same file. */
export function saved({ name: _, since: __, cases, candidates, ...rest }: Report, sdb: string) {
  const kept = candidates.map(({ name, searches, metrics, answers = [], error }) => ({
    name,
    ...(error ? { error } : { metrics, answers: digest(answers.map((a) => a.error ?? a.values)) }),
    searches,
  }));
  return JSON.stringify({ sdb, ...rest, cases: cases.length, candidates: kept }, null, 2) + "\n";
}

/** Compares two saved results. Notes say why numbers may differ for reasons other than settings. */
export function compare(before: string, after: string): NonNullable<Report["since"]> {
  type Saved = Record<"sdb" | "source" | "workload" | "match", string> & {
    candidates: (Pick<Candidate, "name" | "searches" | "metrics" | "error"> & {
      answers?: string;
    })[];
  };
  let old: Saved;
  const now: Saved = JSON.parse(after);
  try {
    old = JSON.parse(before);
    if (!Array.isArray(old.candidates)) throw Error("no candidates");
  } catch {
    return {
      notes: ["The saved result cannot be read. Run with --save to replace it."],
      changes: [],
    };
  }
  const notes = [
    ...(old.source === now.source ? [] : ["The source data changed."]),
    ...(old.workload === now.workload
      ? []
      : ["The cases or the search function changed, so correct and bytes are not comparable."]),
    ...(old.match === now.match
      ? []
      : [`match changed from ${old.match} to ${now.match}, so correct is not comparable.`]),
    ...(old.sdb === now.sdb ? [] : [`SDB changed from ${old.sdb} to ${now.sdb}.`]),
  ];
  const changes = now.candidates.flatMap((c) => {
    const last = old.candidates.find(({ name }) => name === c.name);
    if (!last) return [`${c.name}: new`];
    const parts = [
      ...(json(last.searches) === json(c.searches) ? [] : ["settings changed"]),
      ...(last.answers === c.answers ? [] : ["results changed"]),
      ...metricNames.flatMap((m) => {
        const [from, to] = [last.metrics?.[m], c.metrics?.[m]];
        if (from === to) return [];
        const texts = [amount(m, from), amount(m, to)];
        // A small change can round to the same text.
        const exact = texts[0] === texts[1];
        const [a, b] = exact ? [from, to].map((n) => `${n!.toLocaleString("en-US")} B`) : texts;
        return [`${m} ${a} -> ${b}`];
      }),
    ];
    return parts.length ? [`${c.name}: ${parts.join(", ")}`] : [];
  });
  const removed = old.candidates.filter((c) => now.candidates.every(({ name }) => name !== c.name));
  return { notes, changes: [...changes, ...removed.map(({ name }) => `${name}: removed`)] };
}

export function amount(metric: Metric, value: number | undefined) {
  if (value === undefined) return "-";
  if (!["bytes", "maxBytes", "nextBytes", "size"].includes(metric))
    return value.toLocaleString("en-US");
  if (value < 1024) return value + " B";
  if (value < 1024 ** 2) return (value / 1024).toFixed(1) + " KiB";
  return (value / 1024 ** 2).toFixed(1) + " MiB";
}

export function format(metric: Metric, value: number | undefined, cases = 0) {
  const text = amount(metric, value);
  return value !== undefined && ["correct", "first"].includes(metric) ? `${text}/${cases}` : text;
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
    ...new Set(
      edits.flatMap(({ imports }) => (imports?.split("\n") ?? []).map((line) => "+ " + line)),
    ),
    ...edits.flatMap(({ path, before, after }) => [path, "- " + before, "+ " + after]),
  ].join("\n");
}

/** A benchmark does not run check of sdb.config.ts, so the build decides whether it is safe. */
export const adopt =
  "Then run sdb build, which runs check of sdb.config.ts, and type-check code that uses the changed searches.";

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
  const { pick, picked, since } = report;
  const reasons = report.candidates.flatMap((c) => {
    const errors = (c.answers ?? []).flatMap((a) => a.error ?? a.laterError ?? []);
    const missed = pick && !c.error ? unmet(report.candidates, c, pick) : [];
    return [
      ...(errors.length ? [`${c.name}: ${errors.length} cases failed, such as: ${errors[0]}`] : []),
      ...(missed.length ? [`${c.name}: not chosen because ${missed.join(" and ")}`] : []),
    ];
  });
  const history = since
    ? [
        "",
        since.changes.length ? "Since the saved result:" : "Same numbers as the saved result.",
        ...[...since.notes, ...since.changes].map((line) => "  " + line),
      ]
    : [];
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
            adopt,
          ];
  return [report.name, "", ...lines, "", ...reasons, ...verdict, ...history].join("\n");
}
