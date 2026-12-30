# Type-inference examples

English | [日本語](README.ja.md)

Each file defines table columns, index declarations, and typed queries. You can type-check them without source data or network access.

| Example | Input | Indexes |
| --- | --- | --- |
| [Company Resolver](company-resolver.ts) | Seven columns of `forward.exact_names` | Exact lookup by corporate number and trade name; substring search filtered by municipality |
| [Geocoder](geocoder.ts) | Town name table `town.index_town_name` with an added numeric array column | Candidate list for a normalized town name |
| [udus.dev](udus.dev.ts) | Article URL, title, and normalized search title | Prefix search on title; returns all articles when input is empty |

[Article full-text search](udus-articles.ts) uses Pagefind. In the browser, if you pass a custom `files` adapter to `createClient`, also pass the index root as `baseURL` (an absolute URL ending with `/`).

Each example includes only the search-definition portion—company scoring, full address matching, and site HTML fetching are omitted. To build from real data, pass `indexes` and `destination` from the example (plus `auxiliary` for the article example) to your build config.

## Measuring type-check time

Install dependencies and run the benchmark from the repository root:

```sh
npm run build
node examples/typecheck.mjs
```

The script type-checks each example three times in separate TypeScript processes in randomized order, printing wall-clock time and median in milliseconds. Incremental caching and dependency `.d.ts` checks are disabled while the OS file cache remains warm. Results cover only the declarations and query calls in the three files, not full service builds or runtime queries.
