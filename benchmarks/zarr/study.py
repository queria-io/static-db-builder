# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "numcodecs", "requests", "tifffile", "imagecodecs", "zstandard"]
# ///
"""Bytes and modeled time of reads from arrays cut into chunks of different sizes. See README.md."""
import io, itertools, json, math, sys
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import numpy as np
import requests
import zstandard
from numcodecs import Blosc

DATA = Path(__file__).parent / "data"
ERA5 = "https://storage.googleapis.com/weatherbench2/datasets/era5/1959-2022-6h-"
FINE, COARSE = "240x121_equiangular_with_poles_conservative", "64x32_equiangular_conservative"
SPEED, TRIP = 1250, 80  # bytes per ms (10 Mbps), and ms of a round trip
AT_ONCE = 6
TARGET = SPEED * TRIP / math.sqrt(AT_ONCE)


def get(url):
    reply = requests.get(url, timeout=60)
    return reply.content if reply.ok else None


def each(read, keys):
    with ThreadPoolExecutor(8) as pool:
        return list(pool.map(read, keys))


def terrain(zoom, x, y, n):
    def tile(at):
        body = get(f"https://cyberjapandata.gsi.go.jp/xyz/dem/{zoom}/{x + at[1]}/{y + at[0]}.txt")
        if not body:
            return np.full((256, 256), np.nan, "f4")
        rows = body.decode().split()
        return np.array([[np.nan if v == "e" else float(v) for v in row.split(",")] for row in rows], "f4")

    tiles = each(tile, itertools.product(range(n), range(n)))
    return np.block([tiles[i * n : (i + 1) * n] for i in range(n)])


def weather(name, parts, shape, grid=FINE):
    read = lambda i: Blosc().decode(get(f"{ERA5}{grid}.zarr/{name}/{i + 20}{'.0' * (len(shape) - 1)}"))
    return np.concatenate([np.frombuffer(part, "f4").reshape(shape) for part in each(read, range(parts))])


def population():
    import tifffile

    url = "https://data.worldpop.org/GIS/Population/Global_2000_2020_1km_UNadj/2020/JPN/jpn_ppp_2020_1km_Aggregated_UNadj.tif"
    values = tifffile.imread(io.BytesIO(get(url))).astype("f4")
    return np.where(values < 0, np.nan, values).astype("f4")


SETS = {
    # Read before the size was fixed.
    "terrain": lambda: terrain(14, 14500, 6436, 10),
    "temperature": lambda: weather("2m_temperature", 64, (8, 240, 121)),
    "rain": lambda: weather("total_precipitation_6hr", 64, (8, 240, 121)),
    "population": population,
    "series": lambda: weather("2m_temperature", 200, (100, 64, 32), COARSE).reshape(20000, -1)[:, ::40].T.reshape(-1).copy(),
    # Read after.
    "terrain-coarse": lambda: terrain(10, 900, 400, 8),
    "sea-temperature": lambda: weather("sea_surface_temperature", 48, (8, 240, 121)),
    "wind": lambda: weather("10m_u_component_of_wind", 48, (8, 240, 121)),
    "humidity": lambda: weather("specific_humidity", 8, (8, 13, 240, 121)),
}


def load(name):
    file = DATA / f"{name}.npy"
    if not file.exists():
        DATA.mkdir(exist_ok=True)
        np.save(file, SETS[name]())
    return np.load(file)


def sides(shape, exponent):
    """The same shapes as sidesOf in src/plugins/engine/zarr/size.ts."""
    side = [1] * len(shape)
    for _ in range(exponent):
        open_ = [i for i in range(len(side)) if side[i] < shape[i]]
        if not open_:
            break
        side[min(open_, key=lambda i: (side[i], -i))] *= 2
    return [min(a, b) for a, b in zip(side, shape)]


def windows(values, rng):
    """One cell, a box with sides within 4 times of each other, and a line along one axis."""
    shape, axes = values.shape, values.ndim
    filled = np.argwhere(~np.isnan(values)) if np.isnan(values).any() else None
    centre = lambda: [rng.integers(n) for n in shape] if filled is None else filled[rng.integers(len(filled))]
    for kind in ("cell", "box", "line"):
        for _ in range(60):
            at = centre()
            size = [1] * axes
            while kind == "box":
                scale = 2 ** rng.uniform(1, 22 / axes)
                size = [max(1, min(n, int(scale * 2 ** rng.uniform(-1, 1)))) for n in shape]
                if math.prod(size) <= 2**20:
                    break
            if kind == "line":
                axis = rng.integers(axes)
                size[axis] = min(shape[axis], 2**20 if axes > 1 else 100_000)
            start = [int(max(0, min(p - s // 2, n - s))) for p, s, n in zip(at, size, shape)]
            yield kind, [(a, a + s) for a, s in zip(start, size)]


def run(name):
    values, rng = load(name), np.random.default_rng(1)
    pack, reads = zstandard.ZstdCompressor(level=3), list(windows(values, rng))
    filled = np.argwhere(~np.isnan(values))
    picked = filled[rng.integers(len(filled), size=40)]
    results = {}
    for key, side in {"256": [min(256, n) for n in values.shape], **{k: sides(values.shape, k) for k in range(8, 21)}}.items():
        known = {}

        def size(at):
            if at not in known:
                part = values[tuple(slice(i * s, (i + 1) * s) for i, s in zip(at, side))]
                chunk = np.full(side, np.nan, "f4")
                chunk[tuple(slice(0, n) for n in part.shape)] = part
                known[at] = 0 if np.isnan(part).all() else len(pack.compress(chunk.tobytes()))
            return known[at]

        cost = {"cell": [], "box": [], "line": []}
        for kind, window in reads:
            touched = itertools.product(*[range(a // s, (b - 1) // s + 1) for (a, b), s in zip(window, side)])
            files = [bytes_ for bytes_ in map(size, touched) if bytes_]
            cost[kind].append(sum(files) / SPEED + TRIP * math.ceil(len(files) / AT_ONCE))
        results[key] = {
            "sides": side,
            "bytes": float(np.mean([size(tuple(int(p) // s for p, s in zip(at, side))) for at in picked])),
            "ms": {kind: float(np.mean(times)) for kind, times in cost.items()},
        }
    return name, results


if __name__ == "__main__":
    with ProcessPoolExecutor(4) as pool:
        for name, results in pool.map(run, sys.argv[1:] or SETS):
            sized = {key: result for key, result in results.items() if key != "256"}
            rule = min(sized, key=lambda key: abs(math.log(sized[key]["bytes"] / TARGET)))
            print(name, json.dumps(sized[rule]["sides"]), f"{sized[rule]['bytes'] / 1000:.0f} KB")
            for kind in ("cell", "box", "line"):
                ms = sized[rule]["ms"][kind]
                best = min(result["ms"][kind] for result in sized.values())
                print(f"  {kind:5}{ms:6.0f} ms, best size {best:.0f} ms ({ms / best:.2f}), 256 per axis {results['256']['ms'][kind]:.0f} ms")
