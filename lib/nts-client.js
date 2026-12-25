// Asks one server for authenticated time.
import dgram from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { performance } from 'node:perf_hooks';
import { buildRequest, readResponse } from './ntp-packet.js';
import { establishKeys } from './nts-ke.js';

const ATTEMPTS = 2;

async function exchange({ host, port, cookie, c2s, s2c }, timeoutMs) {
  // IPv4 first, because many home networks announce IPv6 without routing it.
  const { address, family } = await lookup(host, { order: 'ipv4first' });
  const request = buildRequest({ cookie, c2s });
  const socket = dgram.createSocket(family === 6 ? 'udp6' : 'udp4');
  const { promise, resolve, reject } = Promise.withResolvers();
  let sentWall = 0;
  let sentMono = 0;
  let lastRefusal = '';

  const timer = setTimeout(() => {
    reject(new Error(lastRefusal ? `No valid reply: ${lastRefusal}` : 'No reply on UDP. The network may block NTP traffic.'));
  }, timeoutMs);

  socket.on('error', (error) => reject(new Error(`NTP request failed: ${error.code ?? error.message}`, { cause: error })));
  socket.on('message', (packet) => {
    const elapsed = performance.now() - sentMono;
    const reply = readResponse(packet, { ...request, s2c });
    if (reply.ok) resolve({ reply, sentWall, sentMono, elapsed });
    else lastRefusal = reply.reason;
  });
  // A connected UDP socket only delivers packets from this address and port.
  socket.connect(port, address, () => {
    sentWall = Date.now();
    sentMono = performance.now();
    socket.send(request.packet);
  });

  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

/**
 * Turns the four NTP timestamps into an offset and an error bound. The network
 * delay may be uneven in the two directions, so half of it counts as uncertainty.
 */
export function measure({ reply, sentWall, elapsed }) {
  const returnedWall = sentWall + elapsed;
  const offsetMs = (reply.receivedMs - sentWall + (reply.transmittedMs - returnedWall)) / 2;
  const delayMs = Math.max(0, elapsed - (reply.transmittedMs - reply.receivedMs));
  return {
    offsetMs,
    delayMs,
    uncertaintyMs: delayMs / 2 + reply.rootDelayMs / 2 + reply.rootDispersionMs,
    stratum: reply.stratum,
  };
}

/** @param {{ host: string, port?: number, ca?: string }} server */
export async function queryServer(server, { timeoutMs = 3000 } = {}) {
  const session = await establishKeys(server.host, { port: server.port, ca: server.ca });
  let failure;
  // Each attempt spends its own cookie, so requests cannot be linked by cookie.
  for (const cookie of session.cookies.slice(0, ATTEMPTS)) {
    try {
      const sample = await exchange({ ...session, cookie }, timeoutMs);
      // Expressed against the monotonic clock, so later changes to the system clock do not matter.
      const { offsetMs, ...rest } = measure(sample);
      return { ...rest, unixAtMonoZero: sample.sentWall + offsetMs - sample.sentMono };
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}
