# Exploratory HTTPS check

Use the [published demo](https://sdb.staticdatabase.org/demo/) without
uploading any files. This is separate from the holdout. MoMA and Aozora
were already used in earlier experiments.

Run one fresh client per query in sequence, first `chair` on artworks
and then `日本` on works. Read two 20-row pages each, checking ascending
unique IDs across both pages and normalized title inclusion. Stop on a
failed request or assertion. Record response statuses, cumulative GET
counts, decoded response body bytes and elapsed time since client creation.
Do not infer completeness without a source scan or compare partitions
from a single deployed layout.

Run `node benchmarks/partitioning/wan.mjs` after `npm run build` on Node 24.

## Observations on 2026-12-30

Both queries returned 40 rows meeting the checks. Every GET returned HTTP
200. Neither second page triggered another GET. Totals include the manifest.

| Query | Page | GETs so far | Body bytes so far | Elapsed ms |
| --- | ---: | ---: | ---: | ---: |
| MoMA chair | 1 | 5 | 38,268 | 1,048.36 |
| MoMA chair | 2 | 5 | 38,268 | 1,049.01 |
| Aozora 日本 | 1 | 3 | 20,784 | 646.47 |
| Aozora 日本 | 2 | 3 | 20,784 | 646.85 |

Both clients received manifest SHA-256
`cd9d4821737544f1ed74f091a14f18411cef53f130932717c98994daea50ee12`.
The live demo may change. Node 24.8.0 ran both searches in one process,
so connections could be reused and CDN cache state was uncontrolled.
Times include client work and validation between pages. Bytes exclude
protocol overhead and reflect the body after HTTP content decoding.
