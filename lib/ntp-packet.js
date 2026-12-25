// NTPv4 packets protected by NTS extension fields (RFC 5905 and RFC 8915, section 5).
import { randomBytes } from 'node:crypto';
import { sivOpen, sivSeal } from './aes-siv.js';

const HEADER_LENGTH = 48;
const NONCE_LENGTH = 16;
const UNIX_EPOCH_IN_NTP_SECONDS = 2208988800;
const ERA_SECONDS = 2 ** 32;

export const FIELD = {
  UNIQUE_ID: 0x0104,
  COOKIE: 0x0204,
  AUTHENTICATOR: 0x0404,
};

function padTo4(bytes) {
  const extra = (4 - (bytes.length % 4)) % 4;
  return extra === 0 ? bytes : Buffer.concat([bytes, Buffer.alloc(extra)]);
}

export function encodeField(type, body) {
  const padded = padTo4(body);
  const header = Buffer.alloc(4);
  header.writeUInt16BE(type, 0);
  header.writeUInt16BE(padded.length + 4, 2);
  return Buffer.concat([header, padded]);
}

/** Builds the authenticator field covering every byte in `packet` so far. */
export function encodeAuthenticator(key, packet, plaintext = Buffer.alloc(0)) {
  const nonce = randomBytes(NONCE_LENGTH);
  const sealed = sivSeal(key, [packet, nonce], plaintext);
  const lengths = Buffer.alloc(4);
  lengths.writeUInt16BE(nonce.length, 0);
  lengths.writeUInt16BE(sealed.length, 2);
  return encodeField(FIELD.AUTHENTICATOR, Buffer.concat([lengths, nonce, padTo4(sealed)]));
}

/**
 * The transmit timestamp is random rather than the real local time. The server
 * echoes it, so it works as an extra check and reveals nothing about this clock.
 */
export function buildRequest({ cookie, c2s }) {
  const header = Buffer.alloc(HEADER_LENGTH);
  header[0] = 0x23; // leap 0, version 4, mode 3 (client)
  const transmit = randomBytes(8);
  transmit.copy(header, 40);
  const uniqueId = randomBytes(32);
  const covered = Buffer.concat([
    header,
    encodeField(FIELD.UNIQUE_ID, uniqueId),
    encodeField(FIELD.COOKIE, cookie),
  ]);
  return { packet: Buffer.concat([covered, encodeAuthenticator(c2s, covered)]), transmit, uniqueId };
}

/**
 * Converts an NTP timestamp to Unix milliseconds. The 32-bit seconds counter
 * restarts on 2036-02-07, so small values are read as the era after that date.
 */
export function ntpToUnixMs(bytes, at) {
  const seconds = bytes.readUInt32BE(at);
  const fraction = bytes.readUInt32BE(at + 4);
  const era = seconds < 0x80000000 ? ERA_SECONDS : 0;
  return (seconds + era - UNIX_EPOCH_IN_NTP_SECONDS) * 1000 + (fraction / ERA_SECONDS) * 1000;
}

const shortToMs = (bytes, at) => (bytes.readUInt32BE(at) / 65536) * 1000;

function authenticate(packet, start, body, s2c) {
  if (body.length < 4) return false;
  const nonceLength = body.readUInt16BE(0);
  const sealedLength = body.readUInt16BE(2);
  const sealedStart = 4 + Math.ceil(nonceLength / 4) * 4;
  if (nonceLength === 0 || sealedStart + sealedLength > body.length) return false;
  const nonce = body.subarray(4, 4 + nonceLength);
  const sealed = body.subarray(sealedStart, sealedStart + sealedLength);
  return sivOpen(s2c, [packet.subarray(0, start), nonce], sealed) !== null;
}

/**
 * Returns { ok: true, ... } only for an authenticated answer to this request.
 * Otherwise returns { ok: false, reason }, and the caller keeps listening, so a
 * forged packet cannot end the exchange early.
 */
export function readResponse(packet, { transmit, uniqueId, s2c }) {
  const refuse = (reason) => ({ ok: false, reason });
  if (packet.length < HEADER_LENGTH) return refuse('packet too short');
  if ((packet[0] & 0x07) !== 4) return refuse('not a server reply');
  if (((packet[0] >> 3) & 0x07) !== 4) return refuse('not NTP version 4');
  if (!packet.subarray(24, 32).equals(transmit)) return refuse('reply is for another request');

  let idMatches = false;
  let authentic = false;
  let at = HEADER_LENGTH;
  while (at + 4 <= packet.length) {
    const type = packet.readUInt16BE(at);
    const length = packet.readUInt16BE(at + 2);
    if (length < 4 || length % 4 !== 0 || at + length > packet.length) return refuse('malformed extension field');
    const body = packet.subarray(at + 4, at + length);
    if (type === FIELD.UNIQUE_ID) idMatches = body.equals(uniqueId);
    if (type === FIELD.AUTHENTICATOR) {
      authentic = authenticate(packet, at, body, s2c);
      break; // anything after this field is not covered by the authentication
    }
    at += length;
  }

  if (!idMatches) return refuse('unique identifier does not match');
  const stratum = packet[1];
  if (!authentic) {
    return refuse(stratum === 0 ? `server refused the request (${packet.toString('latin1', 12, 16)})` : 'reply is not authenticated');
  }
  if (stratum === 0) return refuse(`server refused the request (${packet.toString('latin1', 12, 16)})`);
  if (stratum > 15 || packet[0] >> 6 === 3) return refuse('server clock is not synchronised');

  return {
    ok: true,
    stratum,
    rootDelayMs: shortToMs(packet, 4),
    rootDispersionMs: shortToMs(packet, 8),
    receivedMs: ntpToUnixMs(packet, 32),
    transmittedMs: ntpToUnixMs(packet, 40),
  };
}
