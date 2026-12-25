import { performance } from 'node:perf_hooks';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sivOpen } from '../lib/aes-siv.js';
import { measure, queryServer } from '../lib/nts-client.js';
import { FIELD } from '../lib/ntp-packet.js';
import { encodeRecord } from '../lib/nts-ke.js';
import { makeCertificate, startFakeServer } from './fake-nts-server.js';

const QUICK = { timeoutMs: 250 };
let certificate;
let running;

beforeAll(async () => {
  certificate = await makeCertificate();
});

afterEach(() => {
  running?.close();
  running = null;
  vi.unstubAllEnvs();
});

async function ask(options, query = QUICK) {
  running = await startFakeServer({ certificate, ...options });
  return queryServer(running.server, query);
}

const errorOf = (sample) => sample.unixAtMonoZero + performance.now() - Date.now();

describe('a full exchange with a server on this computer', () => {
  it('returns the server time', async () => {
    const sample = await ask({ skewMs: 90_000 });
    expect(Math.abs(errorOf(sample) - 90_000)).toBeLessThan(50);
    expect(sample.stratum).toBe(1);
  });

  it('sends an authenticated request that does not reveal the local time', async () => {
    await ask({});
    const [request] = running.requests;
    let at = 48;
    while (request.readUInt16BE(at) !== FIELD.AUTHENTICATOR) at += request.readUInt16BE(at + 2);
    const nonce = request.subarray(at + 8, at + 24);
    const sealed = request.subarray(at + 24, at + 40);
    expect(sivOpen(running.keys().c2s, [request.subarray(0, at), nonce], sealed)).not.toBeNull();
    const sentSeconds = request.readUInt32BE(40) - 2208988800;
    expect(Math.abs(sentSeconds - Date.now() / 1000)).toBeGreaterThan(60);
  });

  it('ignores forged packets and still accepts the real one after them', async () => {
    const forged = (make) => {
      const changed = make();
      changed[43] ^= 1; // transmit timestamp
      return changed;
    };
    const sample = await ask({ replies: (make) => [make({ protect: false }), forged(make), make()] });
    expect(Math.abs(errorOf(sample))).toBeLessThan(50);
  });

  it('uses a new cookie when the first request is lost', async () => {
    let count = 0;
    await ask({ replies: (make) => (count++ === 0 ? [] : [make()]) });
    const cookies = running.requests.map((request) => request.subarray(48 + 36 + 4, 48 + 36 + 68).toString('hex'));
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).not.toBe(cookies[1]);
  });
});

describe('replies that must be refused', () => {
  it.each([
    ['no authentication', (make) => [make({ protect: false })], /not authenticated/],
    ['the wrong key', (make) => [make({ key: Buffer.alloc(32) })], /not authenticated/],
    ['another unique identifier', (make) => [make({ uniqueId: Buffer.alloc(32) })], /unique identifier/],
    ['an unsynchronised clock', (make) => [make({ leap: 3 })], /not synchronised/],
    ['a refusal code', (make) => [make({ protect: false, stratum: 0, kiss: 'NTSN' })], /NTSN/],
    ['a short packet', () => [Buffer.alloc(20)], /too short/],
    ['nothing at all', () => [], /No reply on UDP/],
  ])('%s', async (_name, replies, message) => {
    await expect(ask({ replies })).rejects.toThrow(message);
  });
});

describe('certificates', () => {
  it('refuses an untrusted certificate, even with the Node override set', async () => {
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    running = await startFakeServer({ certificate });
    await expect(queryServer({ ...running.server, ca: undefined }, QUICK)).rejects.toThrow(/Secure key exchange failed/);
    expect(running.requests).toHaveLength(0);
  });

  it('explains that a certificate date problem can mean a wrong computer clock', async () => {
    const expired = await makeCertificate({ notBeforeDate: new Date('2020-01-01'), notAfterDate: new Date('2021-01-01') });
    running = await startFakeServer({ certificate: expired });
    await expect(queryServer(running.server, QUICK)).rejects.toThrow(/computer's clock \(CERT_HAS_EXPIRED\)/);
  });
});

describe('key exchange answers that must be refused', () => {
  const PROTOCOL = encodeRecord(1, true, Buffer.from([0, 0]));
  const AEAD = encodeRecord(4, true, Buffer.from([0, 15]));
  const COOKIE = encodeRecord(5, false, Buffer.alloc(64, 1));
  const END = encodeRecord(0, true);
  it.each([
    ['an error record', [encodeRecord(2, true, Buffer.from([0, 1])), END], /error code 1/],
    ['a different algorithm', [PROTOCOL, encodeRecord(4, true, Buffer.from([0, 30])), COOKIE, END], /AES-SIV-CMAC-256/],
    ['no protocol', [AEAD, COOKIE, END], /NTPv4/],
    ['no cookies', [PROTOCOL, AEAD, END], /no cookies/],
    ['an unknown critical record', [PROTOCOL, AEAD, COOKIE, encodeRecord(99, true), END], /unknown critical record 99/],
    ['a bad server name', [PROTOCOL, AEAD, COOKIE, encodeRecord(6, false, Buffer.from('a b')), END], /invalid NTP server name/],
    ['an unfinished answer', [PROTOCOL, AEAD, COOKIE], /closed the key exchange early/],
  ])('%s', async (_name, records, message) => {
    await expect(ask({ records: Buffer.concat(records) })).rejects.toThrow(message);
  });
});

it('counts half the network delay and the server error as uncertainty', () => {
  const reply = { receivedMs: 1_060, transmittedMs: 1_070, rootDelayMs: 4, rootDispersionMs: 3, stratum: 1 };
  expect(measure({ reply, sentWall: 1_000, elapsed: 50 })).toEqual({ offsetMs: 40, delayMs: 40, uncertaintyMs: 25, stratum: 1 });
});
