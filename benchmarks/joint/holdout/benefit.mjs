// Paired empirical cost differences condition only on what the reader knows.
export function bin(df, batch, files) {
  if (!batch || !files) return null;
  return [Math.ceil(Math.log2(Math.ceil(df / batch) + 1)) - 1, Math.ceil(files / 6)].join("/");
}

export function fit(pairs) {
  const groups = new Map();
  for (const { key, hash, hard, complete } of pairs) {
    const group = groups.get(key) ?? { texts: new Set(), draws: 0, h1: 0, h2: 0 };
    group.texts.add(hash);
    group.draws++;
    for (const p of ["h1", "h2"]) group[p] += hard[p] - complete[p];
    groups.set(key, group);
  }
  return Object.fromEntries([...groups].map(([key, g]) => [key, {
    texts: g.texts.size, draws: g.draws, h1: g.h1 / g.draws, h2: g.h2 / g.draws,
  }]));
}

export function reopen(group) {
  return !!group && group.texts >= 2 && group.h1 > 0 && group.h2 > 0;
}
