import type { PrefixLayout } from "./file-layout.js";
import { validate, type Bound, type Directory } from "./directory.js";

// Count UTF-8 bytes including the envelope, commas and escaping.
function encode(parts: Bound[], version: string, limit: number) {
  const pages: Directory["pages"] = [],
    data: Buffer[] = [];
  let first = 0;
  do {
    const head = JSON.stringify([version, first]).slice(0, -1) + ",[";
    let bytes = Buffer.byteLength(head) + 2;
    const rows: string[] = [];
    for (let i = first; i < parts.length; i++) {
      const row = JSON.stringify([parts[i].min, parts[i].max]);
      const next = bytes + Number(rows.length > 0) + Buffer.byteLength(row);
      if (next > limit && rows.length) break;
      rows.push(row);
      bytes = next;
    }
    data.push(Buffer.from(head + rows.join(",") + "]]"));
    const end = first + rows.length;
    pages.push({
      first,
      bytes,
      ...(first || end < parts.length ? { min: parts[first].min, max: parts[end - 1].max } : {}),
    });
    first = end;
  } while (first < parts.length);
  return { info: { files: parts.length, pages }, data };
}

// Planning assumptions, not measurements. One extra round trip competes
// with the transfer time saved on a cold, selective prefix query.
const latencyMs = 50;
const bytesPerSecond = 20_000_000;
const stageBytes = (latencyMs * bytesPerSecond) / 1000;
export function encodeDirectory(
  parts: Bound[],
  version: string,
  maxFile: number,
  slots: number,
  fileList?: PrefixLayout["fileList"],
  name = "table",
) {
  validate(parts, parts.length);
  const whole = encode(parts, version, Infinity);
  const wholeBytes = whole.data[0].length;
  // With p pages, the sparse index grows as p and two pages cost ~2D/p.
  // Balance those terms once; do not enumerate candidate layouts.
  const avgEntry = wholeBytes / Math.max(1, parts.length);
  const estimatedFence = avgEntry + 40;
  const target = Math.ceil(Math.sqrt((wholeBytes * estimatedFence) / 2));
  const forced = wholeBytes > maxFile;
  const split = encode(parts, version, forced ? maxFile : Math.min(maxFile, target));
  const pages = split.info.pages;
  const indexBytes =
    Buffer.byteLength(JSON.stringify(split.info)) - Buffer.byteLength(JSON.stringify(whole.info));
  const second = pages.slice(1).reduce((max, p) => Math.max(max, p.bytes), 0);
  const splitBytes = pages[0].bytes + second + indexBytes;
  // Count the metadata paid by the first lookup as well as the separate file.
  const inlineBytes = Buffer.byteLength(JSON.stringify({ bounds: { [name]: parts } }));
  const externalBytes =
    Buffer.byteLength(JSON.stringify({ directories: { [name]: whole.info } })) + wholeBytes;
  function decide(choice?: PrefixLayout["fileList"]) {
    // Bytes that must be saved to pay for one more round trip.
    const price = choice === "whole" ? Infinity : choice === "paged" ? 0 : stageBytes;
    const splitReason = forced
      ? "maxFile"
      : pages.length <= 1
        ? "singlePage"
        : pages.length > slots
          ? "fileBudget"
          : splitBytes + price < wholeBytes
            ? "transfer"
            : (choice ?? "latency");
    const savings = splitReason === "transfer" ? wholeBytes - splitBytes - price : 0;
    const reason =
      !forced && inlineBytes <= maxFile && (slots < 1 || inlineBytes <= externalBytes - savings)
        ? "inline"
        : splitReason;
    return {
      reason,
      pages: reason === "inline" ? 0 : forced || reason === "transfer" ? pages.length : 1,
    };
  }
  const baseline = decide();
  const chosen = fileList ? decide(fileList) : baseline;
  const cost = {
    inlineBytes,
    externalBytes,
    wholeBytes,
    splitBytes,
    indexBytes,
    candidatePages: pages.length,
    chosen,
    ...(fileList ? { baseline } : {}),
  };
  return {
    ...(chosen.pages === 0 ? { info: whole.info, data: [] } : chosen.pages === 1 ? whole : split),
    cost,
  };
}
