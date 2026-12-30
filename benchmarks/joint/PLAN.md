# Integrated sizing experiment for #134

Development data only. Freeze before running the new policy. Compare stock auto,
#138 (six files), joint with and without adaptive reads, and the guarded choice.
Use #138 f5018a8 with #136 staging and no library changes.

- Keep #138 posting sizing with D=100000. If requested shared and dedicated
  files cannot fit without relaxing excess 1, use stock posting allocation.
  Bound invalid probes. For dictionary powers of two minimize #139 expected
  occupancy cost including 300 bytes per response and D per six requests,
  uniform distinct key counts 1 through min(8, vocabulary).
- Read up to six dictionary files selected by number of keys. If no key
  is known absent and the remaining dictionaries cost no more waves than
  the potential extra posting waves beyond the first, read them before
  opening postings. Use the actual minimum observed df and batch length.
  Check the full string. Never switch keys after starting pagination.
- Choose joint only if both mixes on 60 calibration queries each (seeds
  13401/13402) fit the file cap, index <=2.5x and no larger mean body
  or mean modeled J on either protocol vs auto. Require strict improvement
  in mean H1 J on at least one mix. Otherwise use auto. Use actual file
  reads including metadata. Keep this decision fixed for evaluation.
- Use the #136 five corpora and NGA, plus German titles at 100k and 1M
  each under 2000 and 20000 files. Evaluate the original 300 draws per
  mix (22/33), excluding their texts from calibration. Check first page
  IDs against a scan. Check all pages for the six small corpora on the
  first ten draws per mix and the NGA outlier. Compare #138 and joint on
  the same inputs. Stop on mismatch. Limit each build to ten minutes.
- Time auto and raw adaptive joint on the six small corpora over #136
  loopback H1/H2, 80 ms and 10 Mbps, same 25 per mix, two passes in
  reverse order. Use auto timings for a fallback. Report raw losses too.
- Advance to a fresh holdout only if the guarded choice has no mean
  first-page byte growth per mix in any cell, fits file and index limits,
  stays within 5% of auto p50 and p95 per protocol and mix, and reduces
  first-page bytes >=10% in both mixes on at least two small corpora.
  Report individual losses over 10%, maximum ratio, build costs, and
  fallback frequency. No default change. No threshold fitting after seeing results.
