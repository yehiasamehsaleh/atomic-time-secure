import { describe, expect, it, vi } from 'vitest';
import { agree } from '../lib/consensus.js';
import { describeDeviceClock, formatDuration, formatInstant, placeOnPageClock } from '../lib/format.js';
import { ntpToUnixMs } from '../lib/ntp-packet.js';
import { createTimeService } from '../lib/time-service.js';

const sample = (value, uncertaintyMs = 10) => ({ value, uncertaintyMs });

describe('agree', () => {
  it('returns the range shared by all servers', () => {
    expect(agree([sample(100), sample(105), sample(95)])).toEqual({ value: 100, uncertaintyMs: 5, agreeing: [0, 1, 2] });
  });

  it('leaves out one wrong server, whatever its position', () => {
    for (const wrong of [0, 1, 2]) {
      const samples = [sample(100), sample(100), sample(100)];
      samples[wrong] = sample(9_000);
      const result = agree(samples);
      expect(result.value).toBe(100);
      expect(result.agreeing).toEqual([0, 1, 2].filter((i) => i !== wrong));
    }
  });

  it('returns null when no two servers overlap, or only one answered', () => {
    expect(agree([sample(0), sample(100), sample(200)])).toBeNull();
    expect(agree([sample(0)])).toBeNull();
    expect(agree([])).toBeNull();
  });
});

describe('time service', () => {
  const servers = ['a', 'b', 'c'].map((host) => ({ host, operator: host, place: '' }));
  const answer = (unixAtMonoZero, uncertaintyMs = 10) => ({ unixAtMonoZero, uncertaintyMs, delayMs: 5, stratum: 1 });

  function build(query) {
    let clock = 0;
    let wall = 1_000_000;
    const spy = vi.fn(query);
    return {
      getTime: createTimeService({ servers, query: spy, now: () => clock, wall: () => wall }),
      spy,
      advance: (ms) => {
        clock += ms;
        wall += ms;
      },
      sleep: (ms) => (wall += ms),
    };
  }

  it('marks the server that disagrees', async () => {
    const { getTime } = build(async ({ host }) => answer(host === 'b' ? 9_000 : 1_000));
    const result = await getTime();
    expect(result).toMatchObject({ ok: true, unixMs: 1_000 });
    expect(result.sources.map(({ status }) => status)).toEqual(['agrees', 'disagrees', 'agrees']);
  });

  it('gives no time when only one server answers', async () => {
    const { getTime } = build(async ({ host }) => {
      if (host !== 'a') throw new Error('down');
      return answer(1_000);
    });
    const result = await getTime();
    expect(result.ok).toBe(false);
    expect(result.unixMs).toBeUndefined();
    expect(result.sources[1]).toMatchObject({ status: 'failed', reason: 'down' });
  });

  it('does not count very uncertain replies', async () => {
    const { getTime } = build(async () => answer(1_000, 5_000));
    expect((await getTime()).ok).toBe(false);
  });

  it('asks once for simultaneous visitors, reuses the result, then asks again', async () => {
    const { getTime, spy, advance } = build(async () => answer(1_000));
    await Promise.all([getTime(), getTime(), getTime()]);
    expect(spy).toHaveBeenCalledTimes(3); // one per server
    advance(20_000);
    expect((await getTime()).unixMs).toBe(21_000);
    expect(spy).toHaveBeenCalledTimes(3);
    advance(11_000);
    await getTime();
    expect(spy).toHaveBeenCalledTimes(6);
  });

  it('asks again after the computer slept, even when the stored result looks fresh', async () => {
    const { getTime, spy, sleep } = build(async () => answer(1_000));
    await getTime();
    sleep(3_600_000);
    await getTime();
    expect(spy).toHaveBeenCalledTimes(6);
  });

  it('tries again soon after a failure', async () => {
    let up = false;
    const { getTime, advance } = build(async () => {
      if (!up) throw new Error('down');
      return answer(1_000);
    });
    expect((await getTime()).ok).toBe(false);
    up = true;
    advance(6_000);
    expect((await getTime()).ok).toBe(true);
  });
});

describe('formats', () => {
  it('reads NTP timestamps on both sides of the 2036 counter restart', () => {
    const stamp = (seconds) => {
      const bytes = Buffer.alloc(8);
      bytes.writeUInt32BE(seconds, 0);
      return ntpToUnixMs(bytes, 0);
    };
    expect(new Date(stamp(0xffffffff)).toISOString()).toBe('2036-02-07T06:28:15.000Z');
    expect(new Date(stamp(0)).toISOString()).toBe('2036-02-07T06:28:16.000Z');
  });

  it('shows UTC time, and midnight as 00', () => {
    expect(formatInstant(Date.UTC(2026, 0, 5, 0, 0, 7, 940), 'utc')).toEqual({ time: '00:00:07', date: expect.stringContaining('5 January 2026'), tenth: 9 });
  });

  it('splits network time evenly and leaves out the server working time', () => {
    const answer = { unixMs: 50_000, tookMs: 300, uncertaintyMs: 30 };
    expect(placeOnPageClock(answer, 1_000, 1_340)).toEqual({ unixAtPageZero: 50_020 - 1_340, uncertaintyMs: 50 });
  });

  it('describes durations and the device clock', () => {
    expect([2.34, 250, 1_500, 90_000, 172_800_000].map(formatDuration)).toEqual(['2.3 ms', '250 ms', '1.50 s', '1.5 min', '2.0 days']);
    expect(describeDeviceClock(500, 20)).toBe('500 ms behind');
    expect(describeDeviceClock(-500, 20)).toBe('500 ms ahead');
    expect(describeDeviceClock(5, 20)).toMatch(/matches/);
  });
});
