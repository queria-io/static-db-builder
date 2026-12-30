# Three-way replication of #138

Use the #136 validation plan, runtime and inputs again with #138 at
f5018a8. This is a known-data replication. Pin the rule before measuring:
excess 1, trip 100000, six dictionary files, no tuning. Compare the same
client with the cap disabled for auto and #137. Run searches serially
within each process because the cap prototype uses global state.

- Five HTTP corpora and the same 25 draws per mix, two passes in reverse
  order, rotating the middle layout by query. Warm H1 (six) and H2 (32)
  links shaped at 80 ms and 10 Mbps. Include manifest and native Zstd.
  Require scan agreement, mean body ratio <= 1 and p50 and p95 ratios
  <= 1.05 in every cell against auto. Report paired losses above 10%.
- German Wikipedia at 100k and 1M, each with 2000 and 20000 files.
  For each build check actual output count, 2.5x index byte ceiling and
  no mean first-page byte regression in either mix against auto.
  Ten queries per mix as before. Ten minutes per build.
- Diagnose the reported NGA maximum on the original 600 draws,
  comparing first pages with and without the reader cap. Exploratory
  only. Never change the gate in response to these observations.
