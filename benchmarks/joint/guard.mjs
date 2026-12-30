export function cost({ bytes, gets, rounds }, width) {
  if (!Number.isSafeInteger(width) || width < 1) throw RangeError("Invalid concurrency");
  return bytes + 300 * gets + 100000 * rounds.reduce((n, r) => n + Math.ceil(r / width), 0);
}
export function choose(base, trial, maxFiles) {
  if (trial.files > maxFiles || trial.indexBytes > 2.5 * base.indexBytes) return false;
  let win = false;
  for (const mix of ["typing", "lookup"]) {
    const a = base.calibration[mix], b = trial.calibration[mix];
    if (b.bytes > a.bytes || b.h1 > a.h1 || b.h2 > a.h2) return false;
    if (b.h1 < a.h1) win = true;
  }
  return win;
}
