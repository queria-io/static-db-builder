# HTTP replication protocol

Freeze before inspecting new inputs. Inherit the [original protocol](protocol.md)
including all 11 settings, limits, continuation probabilities, budgets,
comparison gates and stop conditions. No tuning. Require the gates on
each new dataset and also cap mean HTTP latency regressions at 10% in
each workload. Keep the original TypeScript sample as a transport control.

- Add Japan Post's nationwide UTF-8 postal CSV (concatenate columns 7–9,
  one-based) and OurAirports airports.csv (name). From each take 10,000
  nonempty titles sorted by MD5 of the UTF-8 title then binary title.
  Retain duplicates. Record CSV digests and query lists. Rank as before,
  allowing BMP Unicode letters for postal queries and ASCII letters for
  airports. Use code-unit order to break ties. Keep the same 12 ranks.
- Build once per corpus and layout. Compare a local read and three
  HTTP/1.1 traversals per query and limit on the same files. Use a fresh
  SDB client each time, Node fetch with connection reuse, no response cache,
  a loopback static server, no artificial latency or throttling. Run local
  first then HTTP in three passes rotating query order by four per pass.
  Check every ordered ID against the scan and every page's cumulative
  bytes and request count against local. Reconcile HTTP totals with
  server counters. Stop on any mismatch.
- Report query-weighted means and median/p95 of per-query expectations
  using the median of three HTTP times per query at each p. Include the
  local control, modeled links and prediction error from the original
  protocol. Treat modeled links as scenarios, not loopback forecasts.
  Count response bodies only. Record server requests, connections and
  bytes per build. This measures loopback wall time including decoding.
  No extrapolation to WAN, TLS or browser caches.
- A separate read-only HTTPS check on the deployed demo may exercise
  real network conditions. Exclude it from layout selection and holdouts.
