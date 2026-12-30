# Substring pagination benchmarks

Run with Node.js 24 from the repository root. Use a new output path for each run.

```sh
npm ci --ignore-scripts
npm run build
node benchmarks/posting-rows.mjs benchmarks/synthetic.mjs synthetic.json
npm --prefix site run demo:data
node benchmarks/posting-rows.mjs benchmarks/public.mjs collections.json
```

The Substring pagination workflow runs these commands for changes to the Parquet engine or benchmarks and on manual dispatch. The synthetic case checks that batching saves bytes for a frequent term workload. The public cases sample 10,000 titles per collection in a deterministic order. MoMA uses a pinned revision. Aozora's download changes over time. Keep the CSV files to reproduce a run and compare reports only when the input SHA-256 and query lists match.

A workload module exports a default function returning an array of `{ name, titles, terms }` objects, optionally via a promise. Supply a trusted module path as the first argument. The runner assigns integer IDs in input order and builds an isolated ID and title index for each setting. It checks every ID and its order against a normalized substring scan. Use two or more characters per query. Source titles stay out of the report. Query strings are included.

Each query starts with a fresh client and follows 20-row pages to exhaustion. First and full bytes sum the file payloads read from client creation through the first and last page respectively, including the manifest. Full includes first. These are local reads, excluding HTTP framing, browser caching and application assets. Results include read counts and local elapsed times. Each query runs once. Totals sum bytes across queries, so larger reads carry more weight.

The runner compares omission, `"auto"` and seven fixed sizes from 32 to 2048. For each byte metric, `vsBest` divides the automatic total by the smallest fixed-size total, and `vsOmitted` uses the unbatched total. Values below one indicate savings. The best size can differ between metrics. Inspect file counts, output bytes and build time before choosing a setting. Timings include one build per setting in a fixed order and are sensitive to warm-up and machine load.

For the held-out comparison of fixed, per-token and variable partitions,
see [the partitioning study](partitioning/README.md).
