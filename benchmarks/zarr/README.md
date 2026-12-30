# Chunk size of `grid()`

Without `chunks`, `grid()` picks the chunk size from the data. This page explains the rule and how it was checked.

## The rule

A chunk holds about 41 KB after compression. Its sides are powers of two and as equal as the axes allow.

Two losses pull in opposite directions. Let `D` be the bytes that a connection carries in one round trip (100 KB, such as 80 ms at 10 Mbps), `C` the files that a browser reads at once over HTTP/1.1 (6), and `S` the compressed size of a chunk.

- Reading one cell costs `D + S`, and at least `D`. The loss stays below a factor of 2 while `S <= D`.
- Reading `n` full chunks costs `n * S` plus `D` for every `C` files. The loss stays below a factor of 2 while `S >= D / C`.

Any size from `D / C` to `D`, 17 to 100 KB, keeps both losses within a factor of 2. The rule takes the geometric middle, `D / sqrt(C)`.

The build compresses the chunks around 16 rows and changes the size until it is the nearest power of two. Chunks grow past the target when the host allows too few files. They stop at 4 MiB before compression when the values compress to almost nothing.

## The check

`study.py` cuts arrays into chunks of 2^8 to 2^20 cells, compresses them with zstd, and models 60 reads each of one cell, a box, and a line along one axis. The time is the bytes at 10 Mbps plus 80 ms for every 6 files. It leaves out the manifest and decompression. The times are modeled, not measured in a browser.

| Array | Sides | Cell | Box | Line | Box, 256 per axis |
|---|---|---|---|---|---|
| Terrain | 128, 128 | 1.46 | 1.00 | 1.15 | 1.30 |
| Temperature | 16, 32, 32 | 1.45 | 1.04 | 1.61 | 38 |
| Rain | 16, 32, 32 | 1.47 | 1.05 | 1.63 | 38 |
| Population (94% empty) | 128, 128 | 1.44 | 1.00 | 1.09 | 1.10 |
| Series | 16384 | 1.50 | 1.02 | 1.08 | 14 |
| Terrain, coarse * | 128, 128 | 1.48 | 1.00 | 1.14 | 1.14 |
| Sea temperature * | 32, 32, 64 | 1.31 | 1.00 | 1.40 | 9 |
| Wind * | 16, 32, 32 | 1.53 | 1.05 | 1.62 | 33 |
| Humidity * | 8, 8, 16, 16 | 1.46 | 1.09 | 1.68 | 67 |

Each number divides the mean time by that of the best size for that kind of read. The first idea was `S = D`. The middle replaced it after the first five arrays were read. The arrays with * were read after that, and the rule did not change.

- Boxes are within 9% of the best size on every array.
- Cells and lines are within 1.7 times. The plan for the four new arrays asked for 1.25 times on every kind of read, and these two miss it. No single size reaches it, because one cell is best with chunks of about 1 KB.
- 256 cells per axis, the previous default, was faster only for one cell of the series (81 against 121 ms). It makes chunks of 1 KB with one axis and of up to 25 MB with three.

Set `chunks` when most reads have the same shape, such as `[365, 16, 16]` for a year of values at one place.

## Repeat it

```sh
uv run benchmarks/zarr/study.py
```

It downloads elevation tiles of the Geospatial Information Authority of Japan, ERA5 from WeatherBench 2, and WorldPop to `benchmarks/zarr/data`. Pass names, such as `terrain wind`, to run some of the arrays.
