# Examples that infer types from declarations

English | [日本語](README.ja.md)

Each file has the columns, the searches, and the calls. You can check the types without the source data or a network connection.

| Example | Input | Searches |
| --- | --- | --- |
| [Company Resolver](company-resolver.ts) | Seven columns of `forward.exact_names` | Exact match on corporate number and trade name, and substring match within a municipality |
| [Geocoder](geocoder.ts) | The town name table `town.index_town_name` with an added array of numbers | List of candidates for a normalized town name |
| [udus.dev](udus.dev.ts) | URL, title, and search title of articles | Prefix match on the title. Returns the full list when the input is empty |

[Searching the text of articles](udus-articles.ts) uses Pagefind. In the browser, if you pass your own `files`, also pass the root from which it reads as `baseURL`. It must be an absolute URL that ends with `/`.

Each example contains only the part used for search. Scoring companies, matching full addresses, and fetching the HTML of the site are not included. To build from real data, pass `indexes` and `destination` of the example to the config, and `auxiliary` too for the article example.

## Measure type-checking time

Install the dependencies, and run this at the root of the repository.

```sh
npm run build
node examples/typecheck.mjs
```

This checks each example three times, each time in a separate TypeScript process and in a different order. It prints the wall time from start to exit, and the median, in milliseconds. Incremental caching and type-checking of the declaration files of dependencies are turned off. The file cache of the OS is kept. It covers the declarations and calls in the three files, and does not include the time to build a whole service or to search.
