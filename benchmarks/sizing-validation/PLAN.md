# Validation plan for #137

Freeze before measuring network or scale. This is a replication on known
corpora plus a scale stress test. Inputs are mutable. Record sample hashes.
Use the merged prototype unchanged, and compare auto vs excess 1.

- Use the five holdout loaders in #137. For each mix take every 12th
  query starting at zero, 25 of the original 300 (same seeds).
  Keep repetitions. Check the first 20 IDs in order against a scan.
  Use real generated clients, fresh application caches and warm connections.
- HTTP/1.1 (six connections) and cleartext HTTP/2 (one session, up to
  32 concurrent streams), on loopback. Simulate 80 ms per request
  and 10 Mbps serialized body service per independent server. No TLS or
  separate network emulator. Warm up, then two passes reversing layout
  order. Measure wall time including manifest, bytes, GETs, native Zstd
  time and paired first page losses. Report nearest-rank p50/p95 across
  both passes. This small sample can flag risks, not certify production.
- Require each mix on each protocol to have no more than 5% regression
  in either p50 or p95, no mean body growth and no correctness error.
  Report searches with more than 10% body growth separately. Do not
  change thresholds or select a new rule on these runs.
- Scale German Wikipedia with the same sampling order to 100k and 1M
  rows. Build both layouts with a 20,000-file host cap. Record actual
  files, bytes, build ms, peak RSS, routing and first-page reads on
  ten typing and ten lookup queries per size, checked against a scan.
  Require both builds to fit the cap, candidate index at most 2.5x
  baseline and no mean first-page byte regression per mix. Stop each
  build after ten minutes. Report failures without replacing data.
- Separately characterize known edge cases of budget allocation, rounding
  and invalid fits. These are diagnostic examples, outside the gates.

Pre-run sampling correction: use indices 12i + (i mod 2), i = 0..24.
The generator adds a Tate filter only at odd indices. A fixed even
stride from zero would exclude every filtered query.
