// #139 occupancy model with #138's cost in equivalent bytes. Assume k distinct
// present keys, independent uniform hashing, one equal-size row per key and a
// cold dictionary. The 80 ms / 10 Mbps profile allows six simultaneous GETs.
export function dictionaryCost({ header, row, rows }, buckets) {
  if (!Number.isSafeInteger(buckets) || buckets < 1) throw RangeError("Invalid bucket count");
  if (!Number.isSafeInteger(rows) || rows < 0) throw RangeError("Invalid row count");
  if (!rows) return 0;
  if (![header, row].every(x => Number.isFinite(x) && x > 0)) throw RangeError("Invalid size probe");

  const max = Math.min(8, rows);
  // p[r] is the probability of touching r buckets. Each new key lands
  // in the r occupied buckets with probability r / buckets.
  const p = Array(max + 1).fill(0);
  p[0] = 1;
  let total = 0;
  for (let k = 1; k <= max; k++) {
    for (let r = Math.min(k, buckets); r >= 1; r--) {
      p[r] = p[r] * (r / buckets) + p[r - 1] * (1 - (r - 1) / buckets);
      // All k queried rows are read. The remaining rows independently
      // land in one of these r files with probability r / buckets.
      const touched = k + (rows - k) * (r / buckets);
      const cost = row * touched + (header + 300) * r + 100000 * Math.ceil(r / 6);
      total += p[r] * cost;
    }
    p[0] = 0;
  }
  return total / max;
}

// Minimize expected dictionary cost over all feasible powers of two,
// breaking ties toward fewer files. No reader cap is assumed here.
export function chooseDictionary(input) {
  if (!Number.isSafeInteger(input.slots) || input.slots < 1) throw RangeError("Invalid slot count");
  let best = 1;
  let cost = dictionaryCost(input, best);
  for (let count = 2; count <= input.slots; count *= 2) {
    const candidate = dictionaryCost(input, count);
    if (candidate < cost) {
      best = count;
      cost = candidate;
    }
  }
  return best;
}
