// Combines several servers into one answer and limits how often they are asked.
import { performance } from 'node:perf_hooks';
import { agree } from './consensus.js';
import { queryServer } from './nts-client.js';

// Independent operators in three countries, so no single one decides the result.
export const SERVERS = [
  { host: 'time.cloudflare.com', operator: 'Cloudflare', place: 'Global network' },
  { host: 'ptbtime1.ptb.de', operator: 'PTB', place: 'Germany, national metrology institute' },
  { host: 'nts.netnod.se', operator: 'Netnod', place: 'Sweden' },
];

const CACHE_MS = 30_000;
// A failure is kept for a shorter time, so a brief network problem clears quickly.
const FAILURE_CACHE_MS = 5_000;
// Chosen limit: a sample less certain than this is no better than a wall clock.
const MAX_UNCERTAINTY_MS = 1_000;

// Some systems pause the steady clock during sleep. If it and the system clock
// have moved apart by more than this, the stored time can no longer be trusted.
const MAX_CLOCK_JUMP_MS = 1_000;

export function createTimeService({
  servers = SERVERS,
  query = queryServer,
  now = () => performance.now(),
  wall = () => Date.now(),
} = {}) {
  let cached = null;
  let pending = null;

  async function refresh() {
    const settled = await Promise.allSettled(servers.map((server) => query(server)));
    const sources = settled.map((outcome, i) => {
      const { host, operator, place } = servers[i];
      const base = { host, operator, place };
      if (outcome.status === 'rejected') return { ...base, status: 'failed', reason: outcome.reason.message };
      const sample = outcome.value;
      if (sample.uncertaintyMs > MAX_UNCERTAINTY_MS) {
        return { ...base, status: 'failed', reason: 'Reply was too slow to be useful' };
      }
      return { ...base, status: 'disagrees', sample };
    });

    const usable = sources.filter((source) => source.sample);
    const result = agree(usable.map(({ sample }) => ({ value: sample.unixAtMonoZero, uncertaintyMs: sample.uncertaintyMs })));
    result?.agreeing.forEach((i) => {
      usable[i].status = 'agrees';
    });

    return {
      at: now(),
      wallAt: wall(),
      ok: result !== null,
      unixAtMonoZero: result?.value,
      uncertaintyMs: result?.uncertaintyMs,
      sources: sources.map(({ sample, ...source }) =>
        sample
          ? {
              ...source,
              stratum: sample.stratum,
              delayMs: sample.delayMs,
              uncertaintyMs: sample.uncertaintyMs,
              differenceMs: result ? sample.unixAtMonoZero - result.value : null,
            }
          : source,
      ),
    };
  }

  /** Returns the current time and never throws for a server failure. */
  return async function getTime() {
    const age = cached ? now() - cached.at : Infinity;
    const jumped = cached !== null && Math.abs(wall() - cached.wallAt - age) > MAX_CLOCK_JUMP_MS;
    if (jumped || age > (cached?.ok ? CACHE_MS : FAILURE_CACHE_MS)) {
      // Visitors who arrive together share one round of requests.
      pending ??= refresh().finally(() => {
        pending = null;
      });
      cached = await pending;
    }
    const { at, ok, unixAtMonoZero, uncertaintyMs, sources } = cached;
    const moment = now();
    return ok
      ? { ok, unixMs: unixAtMonoZero + moment, uncertaintyMs, ageMs: moment - at, sources }
      : { ok, error: 'Fewer than two servers gave a matching, authenticated time.', sources };
  };
}

export const getTime = createTimeService();
