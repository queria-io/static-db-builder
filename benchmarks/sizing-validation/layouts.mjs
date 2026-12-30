// --import installs the snapshot's cap before any client module loads.
export const three = process.execArgv.some(arg => arg.endsWith("/v138/benchmarks/partitioning/capped.mjs"));
export const { workspace, buildLibrary } = three
  ? await import("../../.sdb/v138/benchmarks/partitioning/library.mjs")
  : await import("../partitioning/library.mjs");
export const layouts = [["auto"], ["candidate", 1]];
if (three) layouts.push(["trips", { excess: 1, trip: 100000 }]);

export function selectReader(key) {
  if (three) globalThis.sdbCap = key === "trips" ? 6 : undefined;
}

export function order(i, trial) {
  const keys = layouts.map(([key]) => key);
  if (three) keys.push(...keys.splice(0, i % keys.length));
  return trial ? keys.reverse() : keys;
}
