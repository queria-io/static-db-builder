// Small instances only. Positions are zero-based. Each sample is an equally
// likely array of booleans in candidate order, with the same length n.
// A block [start,end) is read if fewer than k+1 matches precede start.
export function reach(samples, k) {
  const probabilities = Array(samples[0].length).fill(0);
  for (const row of samples) {
    let matches = 0;
    for (let i = 0; i < row.length && matches <= k; i++) {
      probabilities[i]++;
      if (row[i]) matches++;
    }
  }
  return probabilities.map(count => count / samples.length);
}

// For n candidates, cost(start,end) gives the complete additive contribution
// of one file (e.g. bytes(start,end) * reachProbability[start]). Infinity
// forbids that interval. Both solvers return an array indexed by exact file
// count, with holes for infeasible counts. Ends are exclusive and include n.
// Add partition-independent metadata once outside these solvers.
function save(table, count, cost, ends) {
  if (cost < (table[count]?.cost ?? Infinity)) table[count] = { cost, ends };
}

export function enumerate(n, cost) {
  const best = [];
  function visit(start, total, ends) {
    if (start === n) save(best, ends.length, total, ends);
    for (let end = start + 1; end <= n; end++) {
      const next = total + cost(start, end);
      if (next < Infinity) visit(end, next, [...ends, end]);
    }
  }
  visit(0, 0, []);
  return best;
}

export function partition(n, cost) {
  const prefixes = Array.from({ length: n + 1 }, () => []);
  prefixes[0][0] = { cost: 0, ends: [] };
  for (let end = 1; end <= n; end++) {
    for (let start = 0; start < end; start++) {
      const block = cost(start, end);
      prefixes[start].forEach((prefix, count) => {
        save(prefixes[end], count + 1, prefix.cost + block, [...prefix.ends, end]);
      });
    }
  }
  return prefixes[n];
}

// Supply one table per list with query frequency already included in costs.
// Return the cheapest plan using at most budget files, or undefined.
// The result's ends contains one endpoint array per list, in input order.
export function allocate(tables, budget) {
  let best = [{ cost: 0, ends: [] }];
  for (const table of tables) {
    const next = [];
    best.forEach((plan, used) => {
      table.forEach((list, count) => {
        if (used + count <= budget) {
          save(next, used + count, plan.cost + list.cost, [...plan.ends, list.ends]);
        }
      });
    });
    best = next;
  }
  return best.reduce((winner, plan) =>
    !winner || plan.cost < winner.cost ? plan : winner, undefined);
}
