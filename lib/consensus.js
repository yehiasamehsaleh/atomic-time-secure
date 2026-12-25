// Marzullo's algorithm: finds the time range that the largest number of servers
// agree on. A single wrong server cannot move the result on its own.

/**
 * @param {{ value: number, uncertaintyMs: number }[]} samples
 * @returns {{ value: number, uncertaintyMs: number, agreeing: number[] } | null}
 *   null when fewer than `minimum` samples overlap.
 */
export function agree(samples, minimum = 2) {
  const edges = samples.flatMap(({ value, uncertaintyMs }) => [
    { at: value - uncertaintyMs, step: 1 },
    { at: value + uncertaintyMs, step: -1 },
  ]);
  // At equal positions an opening edge comes first, so touching ranges overlap.
  edges.sort((a, b) => a.at - b.at || b.step - a.step);

  let depth = 0;
  let best = { depth: 0, low: 0, high: Infinity };
  edges.forEach((edge, i) => {
    depth += edge.step;
    if (edge.step !== 1) return;
    const low = edge.at;
    const high = edges[i + 1].at;
    if (depth > best.depth || (depth === best.depth && high - low < best.high - best.low)) {
      best = { depth, low, high };
    }
  });
  if (best.depth < minimum) return null;

  const agreeing = samples.flatMap(({ value, uncertaintyMs }, i) =>
    value - uncertaintyMs <= best.low && value + uncertaintyMs >= best.high ? [i] : [],
  );
  return { value: (best.low + best.high) / 2, uncertaintyMs: (best.high - best.low) / 2, agreeing };
}
