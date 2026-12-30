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

## Partitioning study

[partitioning/](partitioning) compares ways to cut candidate lists into files: a [cost model](partitioning/MODEL.md), the [plan](partitioning/PLAN.md) that was fixed before the final data was read, and the [decision](partitioning/DECISION.md). To repeat it, build the library, put the data in `benchmarks/partitioning/data` and run each set. A set takes 3 to 10 minutes.

```sh
cd benchmarks/partitioning && mkdir -p data
curl -fsSL https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz | gunzip > data/pg_catalog.csv
curl -fsSL https://dumps.wikimedia.org/jawiki/20261201/jawiki-20261201-all-titles-in-ns0.gz | gunzip > data/jawiki-titles.tsv
curl -fsSLo data/cities500.zip https://download.geonames.org/export/dump/cities500.zip && unzip -d data data/cities500.zip
node experiment.mjs final jawiki jawiki.json
node http.mjs jawiki.json jawiki.http.json
node summary.mjs jawiki.json
```

The Gutenberg and GeoNames files change daily, so later runs have other rows. The reports carry the SHA-256 of theirs. Wikipedia deletes old dumps.

[SIZING.md](partitioning/SIZING.md) is a second study, on the files that several terms share and on the dictionary. Its data goes in the same folder. A set takes up to a minute.

```sh
curl -fsSL https://geolonia.github.io/japanese-addresses/latest.csv -o data/japanese-addresses.csv
curl -fsSL https://raw.githubusercontent.com/tategallery/collection/master/artwork_data.csv -o data/tate.csv
curl -fsSL https://hugovk.github.io/top-pypi-packages/top-pypi-packages.min.json -o data/pypi.json
for w in zhwiki dewiki; do
  curl -fsSL https://dumps.wikimedia.org/$w/latest/$w-latest-all-titles-in-ns0.gz | gunzip > data/$w-titles.tsv
done
node sizes.mjs holdout addresses addresses.json
node sizes-summary.mjs addresses.json
```

The rules of the second and third study are now what `postingRows: "auto"` does, with [a second read of the dictionary](partitioning/TRIPS.md#after-the-study-a-second-read-of-the-dictionary). Their scripts change the library as it was before that and stop with an error on a newer one, so run them in a checkout of `f5018a8` (`git fetch origin pull/138/head`).

[TRIPS.md](partitioning/TRIPS.md) is a third study. It counts round trips as well as bytes and also sizes the blocks of long lists. Most sets take one to two minutes.

```sh
for w in kowiki ruwiki; do
  curl -fsSL https://dumps.wikimedia.org/$w/20261201/$w-20261201-all-titles-in-ns0.gz | gunzip > data/$w-titles.tsv
done
curl -fsSL https://adresse.data.gouv.fr/data/ban/adresses/latest/csv/adresses-35.csv.gz | gunzip > data/adresses-35.csv
curl -fsSL https://raw.githubusercontent.com/NationalGalleryOfArt/opendata/main/data/objects.csv -o data/nga-objects.csv
curl -fsSL https://media.githubusercontent.com/media/metmuseum/openaccess/master/MetObjects.csv -o data/MetObjects.csv
node --import ./capped.mjs trips.mjs unseen nga nga.json
node trips-summary.mjs nga.json
```

## Chunk size of `grid()`

[zarr/](zarr) explains how the build chooses the chunks of an array and compares other sizes.
