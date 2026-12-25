import { fileName } from "../../../../core/names.js";
import { prefix, type Destination } from "../../../../core/host.js";
import type { RangeRead } from "../../../../core/read.js";
export type Bound = { min: string; max: string };
type Page = { first: number; bytes: number; min?: string; max?: string };
export type Directory = { files: number; pages: Page[] };
export type DirectoryFiles = (path: string) => Promise<ArrayBuffer | null>;
/** Keeps the checked pages, so that clients of the same version read and check each page once. */
export type Remember = <T>(path: string, load: () => Promise<T>) => Promise<T>;

export function directoryName(destination: Destination, name: string, page: number) {
  const tag =
    "version" in destination.pin
      ? "v" +
        Array.from(new TextEncoder().encode(destination.pin.version), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("")
      : "bundled";
  return destination.manifest + "." + tag + "." + fileName(name) + "." + page + ".json";
}
export function directoryPath(destination: Destination, name: string, page: number) {
  return prefix(destination) + "/" + directoryName(destination, name, page);
}

export function validate(parts: Bound[], size: number) {
  if (
    !Array.isArray(parts) ||
    parts.length !== size ||
    parts.some(
      ({ min, max }, i) =>
        typeof min !== "string" ||
        typeof max !== "string" ||
        compare(min, max) > 0 ||
        (i > 0 && compare(parts[i - 1].max, min) > 0),
    )
  )
    throw Error("invalid sorted bounds");
}
export function directory(
  info: Directory,
  destination: Destination,
  name: string,
  size: number,
  version: string,
  load?: DirectoryFiles,
  remember: Remember = (_, load) => load(),
) {
  const { files, pages } = info;
  if (
    files !== size ||
    !Number.isSafeInteger(files) ||
    files < 0 ||
    !Array.isArray(pages) ||
    !pages.length ||
    pages.some(
      ({ first, bytes }, i) =>
        !Number.isSafeInteger(first) ||
        !Number.isSafeInteger(bytes) ||
        bytes <= 0 ||
        (i === 0 ? first !== 0 : first <= pages[i - 1].first || first >= files),
    )
  )
    throw Error("invalid prefix directory");
  if (pages.length > 1) validate(pages as Bound[], pages.length);
  const cache = new Map<number, Promise<Bound[]>>();
  async function get(i: number, range?: RangeRead) {
    const path = directoryPath(destination, name, i),
      page = pages[i];
    const input = load ? await load(path) : await range?.(path, 0, page.bytes);
    if (!input || input.byteLength !== page.bytes)
      throw Error("missing or short directory " + path);
    const [v, start, rows] = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input));
    if (v !== version || start !== page.first || !Array.isArray(rows))
      throw Error("invalid directory version or page");
    const bounds: Bound[] = rows.map(([min, max]: string[]) => ({ min, max }));
    validate(bounds, (pages[i + 1]?.first ?? files) - page.first);
    if (pages.length > 1 && (bounds[0].min !== page.min || bounds.at(-1)!.max !== page.max))
      throw Error("invalid directory page");
    return bounds;
  }
  return async (range: RangeRead | undefined, key: string) => {
    const hits = pages.flatMap((page, i) => {
      if (pages.length > 1 && !matches(page as Bound, key)) return [];
      let pending = cache.get(i);
      if (!pending) {
        pending = remember(directoryPath(destination, name, i), () => get(i, range));
        cache.set(i, pending);
        pending.catch(() => cache.delete(i));
      }
      return [
        pending.then((parts) => {
          let lo = 0,
            hi = parts.length;
          while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (compare(parts[mid].max, key) < 0) lo = mid + 1;
            else hi = mid;
          }
          const ids: number[] = [];
          for (let j = lo; j < parts.length && matches(parts[j], key); j++)
            ids.push(page.first + j);
          return ids;
        }),
      ];
    });
    return (await Promise.all(hits)).flat();
  };
}
export function matches({ min, max }: Bound, key: string) {
  return compare(max, key) >= 0 && (compare(min, key) <= 0 || min.startsWith(key));
}
// DuckDB's binary collation orders UTF-8 by Unicode scalar value, unlike JS UTF-16.
function compare(a: string, b: string) {
  for (let i = 0; i < a.length && i < b.length; ) {
    const x = a.codePointAt(i)!,
      y = b.codePointAt(i)!;
    if (x !== y) return x - y;
    i += x > 65535 ? 2 : 1;
  }
  return a.length - b.length;
}
