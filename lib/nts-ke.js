// NTS Key Establishment (RFC 8915, section 4): a TLS 1.3 connection that yields
// two keys and a set of cookies for the NTP exchange that follows.
import tls from 'node:tls';

export const NTS_KE_PORT = 4460;
const ALPN = 'ntske/1';
const EXPORTER_LABEL = 'EXPORTER-network-time-security';
const AEAD_AES_SIV_CMAC_256 = 15;
const NTPV4 = 0;
const MAX_RESPONSE_BYTES = 65536;

const RECORD = {
  END: 0,
  NEXT_PROTOCOL: 1,
  ERROR: 2,
  WARNING: 3,
  AEAD: 4,
  COOKIE: 5,
  SERVER: 6,
  PORT: 7,
};

const CLOCK_ERRORS = new Set(['CERT_NOT_YET_VALID', 'CERT_HAS_EXPIRED']);

export function encodeRecord(type, critical, body = Buffer.alloc(0)) {
  const header = Buffer.alloc(4);
  header.writeUInt16BE((critical ? 0x8000 : 0) | type, 0);
  header.writeUInt16BE(body.length, 2);
  return Buffer.concat([header, body]);
}

function uint16(value) {
  const out = Buffer.alloc(2);
  out.writeUInt16BE(value);
  return out;
}

export function buildKeRequest() {
  return Buffer.concat([
    encodeRecord(RECORD.NEXT_PROTOCOL, true, uint16(NTPV4)),
    encodeRecord(RECORD.AEAD, true, uint16(AEAD_AES_SIV_CMAC_256)),
    encodeRecord(RECORD.END, true),
  ]);
}

/** Splits bytes into records. Returns null until the End of Message record arrives. */
export function readRecords(bytes) {
  const records = [];
  let at = 0;
  while (at + 4 <= bytes.length) {
    const head = bytes.readUInt16BE(at);
    const end = at + 4 + bytes.readUInt16BE(at + 2);
    if (end > bytes.length) return null;
    const record = { type: head & 0x7fff, critical: head >= 0x8000, body: bytes.subarray(at + 4, end) };
    records.push(record);
    if (record.type === RECORD.END) return records;
    at = end;
  }
  return null;
}

/** Validates the server's records and returns what the NTP step needs. */
export function interpretRecords(records, defaultHost) {
  const result = { host: defaultHost, port: 123, cookies: [] };
  let protocolOk = false;
  let aeadOk = false;

  for (const { type, critical, body } of records) {
    switch (type) {
      case RECORD.END:
        break;
      case RECORD.NEXT_PROTOCOL:
        protocolOk = body.length === 2 && body.readUInt16BE(0) === NTPV4;
        break;
      case RECORD.AEAD:
        aeadOk = body.length === 2 && body.readUInt16BE(0) === AEAD_AES_SIV_CMAC_256;
        break;
      case RECORD.ERROR:
        throw new Error(`Key exchange refused, error code ${body.length === 2 ? body.readUInt16BE(0) : 'unknown'}`);
      case RECORD.WARNING:
        throw new Error('Key exchange returned a warning this client does not know');
      case RECORD.COOKIE:
        if (body.length === 0) throw new Error('Key exchange returned an empty cookie');
        result.cookies.push(Buffer.from(body));
        break;
      case RECORD.SERVER: {
        const host = body.toString('latin1');
        if (!/^[A-Za-z0-9.:-]{1,255}$/.test(host)) throw new Error('Key exchange returned an invalid NTP server name');
        result.host = host;
        break;
      }
      case RECORD.PORT:
        if (body.length !== 2 || body.readUInt16BE(0) === 0) throw new Error('Key exchange returned an invalid NTP port');
        result.port = body.readUInt16BE(0);
        break;
      default:
        if (critical) throw new Error(`Key exchange returned unknown critical record ${type}`);
    }
  }

  if (!protocolOk) throw new Error('Server did not agree to NTPv4');
  if (!aeadOk) throw new Error('Server did not agree to AES-SIV-CMAC-256');
  if (result.cookies.length === 0) throw new Error('Server sent no cookies');
  return result;
}

function exportKey(socket, direction) {
  const context = Buffer.from([0, NTPV4, 0, AEAD_AES_SIV_CMAC_256, direction]);
  return socket.exportKeyingMaterial(32, EXPORTER_LABEL, context);
}

function describeTlsError(error) {
  if (CLOCK_ERRORS.has(error.code)) {
    return new Error(
      `Certificate dates do not match this computer's clock (${error.code}). ` +
        'If the computer date is far off, correct it by hand and try again.',
      { cause: error },
    );
  }
  return new Error(`Secure key exchange failed: ${error.code ?? error.message}`, { cause: error });
}

/**
 * @param {string} host
 * @param {{ port?: number, timeoutMs?: number, ca?: string }} [options] `ca` lets the tests trust their own certificate.
 */
export function establishKeys(host, { port = NTS_KE_PORT, timeoutMs = 6000, ca } = {}) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const socket = tls.connect({
    host,
    port,
    servername: host,
    ALPNProtocols: [ALPN],
    minVersion: 'TLSv1.3',
    ca,
    // Stated here so NODE_TLS_REJECT_UNAUTHORIZED=0 cannot switch verification off.
    rejectUnauthorized: true,
  });
  const timer = setTimeout(() => socket.destroy(new Error('timed out')), timeoutMs);
  let received = Buffer.alloc(0);

  socket.on('secureConnect', () => {
    if (socket.alpnProtocol !== ALPN) {
      socket.destroy(new Error('server does not offer NTS'));
      return;
    }
    socket.write(buildKeRequest());
  });
  socket.on('data', (chunk) => {
    received = Buffer.concat([received, chunk]);
    if (received.length > MAX_RESPONSE_BYTES) {
      socket.destroy(new Error('response too large'));
      return;
    }
    const records = readRecords(received);
    if (!records) return;
    try {
      const session = interpretRecords(records, host);
      resolve({ ...session, c2s: exportKey(socket, 0), s2c: exportKey(socket, 1) });
    } catch (error) {
      reject(error);
    }
    socket.destroy();
  });
  socket.on('error', (error) => reject(describeTlsError(error)));
  // After a result this reject has no effect, because the promise is already settled.
  socket.on('close', () => reject(new Error('Server closed the key exchange early')));

  return promise.finally(() => clearTimeout(timer));
}
