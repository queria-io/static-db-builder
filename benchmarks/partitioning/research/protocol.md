# Test of a distribution-free proposal

Freeze before opening the new input. No tuning after results. The old
three datasets are development controls. Use the first 4,096 trimmed
UTF-8 lines containing two consecutive ASCII letters in the Project
Gutenberg plain text of Pride and Prejudice (#1342), including boilerplate,
in file order as the new holdout. For this one use document-frequency
ranks 2, 5, 15, 45, 150 and 450 for each of two and three ASCII letters.
Keep the original ranks for controls. Record digests. Stop on a missing
rank or failed correctness check. Do not substitute a different holdout.

Compare auto, fixed 64, the earlier variable rule and a minimax proposal.
Reuse the HTTP protocol including all three passes, limits, continuation
probabilities, budget and adoption criteria. Treat a single failed gate
as enough to reject replacement. Compare only feasible builds. Report
all four even if infeasible. No shipping change.

The proposal keeps exactly ceil(df/auto) chunks per token. Estimate
compressed file cost h + c*n from the same auto sample at 32 and 256
rows. Use positive slope and nonnegative intercept, falling back to auto
if the fit is invalid. Treat every stop from 2 through df as possible
for a paginated search. Minimize the worst ratio of sequential data bytes
to h+c*stop with that file count, using the furthest feasible cuts at
each ratio. No query or dataset flags, RTT prior, metadata credit or
recorded traces. Use the stock speculative reader. No promise of a
physical win. Reject a model guarantee if the greedy objective differs
from exhaustive search by more than 1e-8 on the small test grid.

Also compare model ratios for each legal stop on short lists, with
and without speculative windows. Test a second model with an explicit
10% pointwise constraint versus auto across both payload and high
request overhead. Report whether that constraint leaves room to move
the first cut. Do not use the holdout to choose a new constraint.
