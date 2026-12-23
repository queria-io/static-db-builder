import {
  adopt,
  amount,
  current,
  format,
  graded,
  metricNames,
  metrics,
  requirement,
  unmet,
  type Answer,
  type Candidate,
  type Report,
} from "./benchmark.js";

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Strings without quotes, other values as JSON. */
const plain = (json: string) => {
  const value: unknown = JSON.parse(json);
  return typeof value === "string" ? value : json;
};
/** The first values of a list that can be long. */
const some = (values: string[]) => {
  const rest = values.length - 5;
  return values.slice(0, 5).map(plain).join(", ") + (rest > 0 ? ` and ${rest} more` : "");
};
/** Query fields as "name: value", which is easier to scan than JSON. */
const queryText = (query: unknown) => {
  if (!query || typeof query !== "object" || Array.isArray(query))
    return plain(JSON.stringify(query));
  return Object.entries(query)
    .map(([key, value]) => `${key}: ${plain(JSON.stringify(value))}`)
    .join("\n");
};

const style = `
:root{color-scheme:light dark;--surface:#fff;--page:#f7f7f7;--ink:#191919;--soft:#666;--line:#e7e7e7;--bar:#257de0;--good:#006c10;--bad:#c02a2b}
@media(prefers-color-scheme:dark){:root{--surface:#191919;--page:#101010;--ink:#efefef;--soft:#9c9c9c;--line:#303030;--bar:#338ced;--good:#53c556;--bad:#f07071}}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);font:14px/1.5 system-ui,sans-serif}
main{max-width:1440px;margin:0 auto;padding:32px 20px 64px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:32px 0 8px}h3{font-size:14px;margin:16px 0 0}
p{margin:0 0 8px}.soft{color:var(--soft)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:8px;padding:16px;margin-top:16px}
.wide{overflow-x:auto;background:var(--surface);border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%}
th,td{padding:8px 12px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}
tr:last-child>*{border-bottom:0}
thead th{color:var(--soft);font-weight:500;white-space:nowrap}
.numbers td{font-variant-numeric:tabular-nums;white-space:nowrap}
.picked th{box-shadow:inset 3px 0 var(--bar)}
.tag{font-size:12px;font-weight:500;color:var(--soft);display:block}
.track{height:4px;margin-top:4px;min-width:72px}.track i{display:block;height:4px;border-radius:0 2px 2px 0;background:var(--bar)}
.better{color:var(--good)}.worse{color:var(--bad)}
.delta{display:block;font-size:12px}.numbers th[scope=row]{white-space:nowrap}.cases th[scope=row]{white-space:pre-line}
pre{margin:8px 0 0;padding:12px;background:var(--page);border-radius:6px;overflow-x:auto;font:13px/1.6 ui-monospace,Menlo,monospace}
button{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--line);border-radius:6px;padding:4px 12px;cursor:pointer}
button[aria-pressed=true]{border-color:var(--bar);box-shadow:inset 0 0 0 1px var(--bar)}
button:focus-visible{outline:2px solid var(--bar);outline-offset:2px}
.filters{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 12px}
ol{margin:0;padding-left:20px}.cases td,.cases th{overflow-wrap:anywhere;min-width:180px;font-weight:400}
.cases details summary{cursor:pointer;color:var(--soft)}
.after{margin-top:12px}pre+button{margin-top:8px}
[hidden]{display:none}
`;

const script = `
const rows=[...document.querySelectorAll("[data-case]")],none=document.querySelector("#none");
const buttons=[...document.querySelectorAll("[data-filter]")];
function show(filter){for(const b of buttons)b.setAttribute("aria-pressed",b.dataset.filter===filter);
let n=0;for(const r of rows){r.hidden=filter!=="all"&&!r.dataset.case.split(" ").includes(filter);n+=!r.hidden}none.hidden=n>0}
for(const b of buttons)b.onclick=()=>show(b.dataset.filter);
show(buttons.find(b=>b.dataset.count>0)?.dataset.filter??"all");
for(const b of document.querySelectorAll("[data-copy]"))b.onclick=async()=>{await navigator.clipboard.writeText(b.dataset.copy);b.textContent="Copied"};
`;

function numbers(report: Report) {
  const base = report.candidates[0].metrics;
  const most = Object.fromEntries(
    metricNames.map((m) => [m, Math.max(0, ...report.candidates.map((c) => c.metrics?.[m] ?? 0))]),
  );
  const head = metricNames
    .map((m) => `<th scope="col" title="${escape(metrics[m].about)}">${metrics[m].label}</th>`)
    .join("");
  const rows = report.candidates.map((c) => {
    const tags = [
      ...(c.name === current ? ["sdb.config.ts"] : []),
      ...(c.name === report.picked ? ["Chosen"] : []),
    ];
    const missed = report.pick && !c.error ? unmet(report.candidates, c, report.pick) : [];
    const label = `<th scope="row">${escape(c.name)}${tags.map((t) => `<span class="tag">${t}</span>`).join("")}${missed.map((t) => `<span class="tag worse">${escape(t)}</span>`).join("")}</th>`;
    const cells = c.error
      ? `<td colspan="${metricNames.length}"><span class="worse">Not built:</span> ${escape(c.error)}</td>`
      : metricNames
          .map((m) => {
            const value = c.metrics?.[m];
            const text = format(m, value, graded(report, m));
            if (value === undefined) return `<td>${text}</td>`;
            const { better } = metrics[m];
            const from = base?.[m];
            let delta = "";
            if (c.name !== current && from !== undefined && from !== value) {
              const improved = better === "more" ? value > from : value < from;
              const change =
                better === "more" || !from
                  ? (value > from ? "+" : "−") + Math.abs(value - from).toLocaleString("en-US")
                  : (value > from ? "+" : "−") +
                    Math.round((Math.abs(value - from) / from) * 100) +
                    "%";
              delta = `<span class="delta ${improved ? "better" : "worse"}">${change} ${improved ? "better" : "worse"}</span>`;
            }
            const bar =
              better === "less" && !["failed", "regressions"].includes(m) && most[m]
                ? `<div class="track"><i style="width:${((value / most[m]) * 100).toFixed(1)}%"></i></div>`
                : "";
            return `<td>${text}${bar}${delta}</td>`;
          })
          .join("");
    return `<tr${c.name === report.picked ? ' class="picked"' : ""}>${label}${cells}</tr>`;
  });
  return `<div class="wide"><table class="numbers"><thead><tr><th scope="col">Settings</th>${head}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function result(answer: Answer, expected: string[] | null, match: Report["match"]) {
  if (answer.error) return `<span class="worse">Failed:</span> ${escape(answer.error)}`;
  const wanted = new Set(expected);
  const item = (value: string) =>
    `<li>${escape(plain(value))}${wanted.has(value) ? ' <span class="better">✓ expected</span>' : ""}</li>`;
  const shown = answer.values.slice(0, 5).map(item).join("");
  const rest = answer.values.slice(5);
  const list = answer.values.length ? `<ol>${shown}</ol>` : '<span class="soft">No results</span>';
  const more = rest.length
    ? `<details><summary>${rest.length} more</summary><ol start="6">${rest.map(item).join("")}</ol></details>`
    : "";
  const missing = (expected ?? []).filter((value) => !answer.values.includes(value));
  const extra = answer.values.filter((value) => !wanted.has(value));
  const problem =
    answer.correct !== false
      ? ""
      : missing.length
        ? `Missing: ${some(missing)}`
        : !expected?.length
          ? "Expected no results"
          : extra.length
            ? `Not expected: ${some(extra)}`
            : `Expected in this ${match}: ${some(expected)}`;
  const wrong = problem ? `<div class="worse">${escape(problem)}</div>` : "";
  const later = answer.laterError
    ? `<div class="worse">Failed after another search: ${escape(answer.laterError)}</div>`
    : "";
  const cost = `<div class="soft">${amount("bytes", answer.bytes)}, ${answer.reads} reads, ${answer.trips} round trips</div>`;
  return list + more + wrong + later + cost;
}

function cases(report: Report) {
  const built = report.candidates.filter((c) => c.answers);
  const count = { regressed: 0, wrong: 0, different: 0 };
  const rows = report.cases.map(({ query, expected }, i) => {
    const answers = built.map((c) => c.answers![i]);
    const wrong = answers.some((a) => a.correct === false || a.error || a.laterError);
    const regressed = answers[0].correct && answers.some((a) => !a.correct);
    count.regressed += Number(regressed);
    const different = new Set(answers.map((a) => JSON.stringify([a.values, a.error]))).size > 1;
    count.wrong += Number(wrong);
    count.different += Number(different);
    const kinds = [
      ...(regressed ? ["regressed"] : []),
      ...(different ? ["different"] : []),
      ...(wrong ? ["wrong"] : []),
    ].join(" ");
    return `<tr data-case="${kinds}"><th scope="row">${escape(queryText(query))}</th>${answers.map((a) => `<td>${result(a, expected, report.match)}</td>`).join("")}</tr>`;
  });
  const button = (id: string, label: string, n: number) =>
    `<button type="button" data-filter="${id}" data-count="${n}">${label} (${n})</button>`;
  return [
    '<h2>Searches</h2><div class="filters">',
    button("regressed", "Regressions", count.regressed),
    button("different", "Different results", count.different),
    button("wrong", "Not correct or failed", count.wrong),
    button("all", "All", rows.length),
    '</div><div class="wide"><table class="cases"><thead><tr><th scope="col">Query</th>',
    ...built.map((c) => `<th scope="col">${escape(c.name)}</th>`),
    `</tr></thead><tbody>${rows.join("")}</tbody></table></div>`,
    '<p id="none" class="soft" hidden>No searches here.</p>',
  ].join("");
}

/** The change as a diff, and buttons that copy only what goes into the config. */
function change({ edits }: Candidate) {
  if (!edits.length) return '<p class="soft">Same as the current settings.</p>';
  const copy = (label: string, text: string) =>
    `<button type="button" data-copy="${escape(text)}">${label}</button>`;
  const imports = [...new Set(edits.flatMap((e) => e.imports?.split("\n") ?? []))].join("\n");
  return [
    imports ? `<pre>${escape(imports)}</pre>${copy("Copy the import", imports)}` : "",
    ...edits.map(
      ({ path, before, after, code }) =>
        `<pre>${escape(`${path}\n- ${before}\n+ ${after}`)}</pre>${code ? copy("Copy the new setting", code) : ""}`,
    ),
  ].join("");
}

function history({ since }: Report) {
  if (!since) return "";
  const list = (lines: string[]) =>
    lines.length ? `<ul>${lines.map((line) => `<li>${escape(line)}</li>`).join("")}</ul>` : "";
  return `<h2>Since the saved result</h2><div class="card">${list(since.notes)}${list(since.changes) || "Same numbers."}</div>`;
}

function choice(report: Report) {
  const { pick, picked } = report;
  if (!pick)
    return '<p class="soft">Add <code>pick</code> to the benchmark to choose by its numbers.</p>';
  const rule = escape(requirement(pick));
  if (!picked)
    return `<div class="card"><strong>No candidate meets the rule</strong><p class="soft">${rule}</p></div>`;
  if (picked === current)
    return `<div class="card"><strong>Keep the current settings</strong><p class="soft">Rule: ${rule}</p></div>`;
  const candidate = report.candidates.find((c) => c.name === picked)!;
  return [
    `<div class="card"><strong>Chosen: ${escape(picked)}</strong><p class="soft">Rule: ${rule}</p>`,
    "<p>Edit <code>sdb.config.ts</code>:</p>",
    change(candidate),
    `<p class="after">${escape(adopt)}</p></div>`,
  ].join("");
}

/** One self-contained page. It holds the queries and results, so share it with care. */
export function page(report: Report) {
  const others = report.candidates.filter((c) => c.name !== current && c.name !== report.picked);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';script-src 'unsafe-inline'">
<title>${escape(report.name)} benchmark</title><style>${style}</style></head><body><main>
<h1>${escape(report.name)}</h1>
<p class="soft">${report.cases.length} searches on the same data. Percentages compare with the current settings.</p>
${choice(report)}
<h2>Settings compared</h2>${numbers(report)}
<details class="card"><summary>What the numbers mean</summary><ul>${metricNames.map((m) => `<li><strong>${metrics[m].label}</strong> (<code>${m}</code>): ${escape(metrics[m].about)}</li>`).join("")}</ul></details>
${others.length ? `<details class="card"><summary>Changes for the other candidates</summary>${others.map((c) => `<h3>${escape(c.name)}</h3>${change(c)}`).join("")}</details>` : ""}
${history(report)}
${cases(report)}
</main><script>${script}</script></body></html>
`;
}
