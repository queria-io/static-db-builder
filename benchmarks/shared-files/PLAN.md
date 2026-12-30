# Frozen development comparison for #134

Question: does considering the other keys in a hash bucket improve the
use of a fixed number of extra posting files? Keep the stock auto cuts,
long-list routing and reader. This is a development study. All corpora
have been discussed previously.

- Use the three 40,000-row samples and title tokenizer of #133
  (Gutenberg with language filters, GeoNames and Japanese Wikipedia).
  Add 40,000 Japan Post addresses, columns 7 through 9 concatenated,
  ordered by MD5 of title then title. Stop a corpus on missing input.
- Use 300 typing and 300 lookup searches per corpus at page size 20.
  Draw with #133's mixes using seeds 13422 and 13433. Exclude normalized
  strings in #133's seeds 11, 22 and 33 and in #132's Japanese address
  study. Take the first 300 distinct remaining strings from 3,000 draws
  per mix. Exclude typing strings from lookup. These are disjoint samples,
  not production logs. Some searches may still route to the same keys.
- Compare unchanged auto, promotion above 32 or 82 rows, and equal-budget
  df, uniform and weighted allocation. Preserve at least one key in each
  occupied shared bucket for equal-budget comparisons. Grant at most 512
  extra slots (a resource scenario, not a learned threshold), subject to
  available writer slots. Require equal promotions across the three
  allocators. Record actual total files, output bytes, build time and
  memory. Reject builds exceeding 20,000 files or 256 MiB.
- Primary candidate: weighted (access proportional to document frequency).
  Uniform is a sensitivity check. To justify a fresh holdout, require
  at least 5% fewer mean first-page bytes than auto on both mixes of
  at least two corpora and at least 2% fewer than equal-budget df in
  both mixes of at least two. Require no mean first or full regression
  versus auto above 2% in any mix, no cumulative page above 1.10 times
  auto, and no increase in GET-equivalent reads. No new default here.
- Count actual local file payloads including all metadata. Separately
  report posting bytes, metadata, and maximum per-page ratios. Check
  every returned ID and order against a normalized scan through the last
  page. Stop on any mismatch, insufficient queries, unsupported layout
  or ten minutes per build. Fix instrumentation only, log any reruns.
  Do not tune thresholds on these data.
