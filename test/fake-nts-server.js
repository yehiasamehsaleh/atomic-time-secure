// A complete NTS server on this computer: real TLS key exchange and real UDP
// replies, with switches to misbehave in chosen ways.
import dgram from 'node:dgram';
import { once } from 'node:events';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import selfsigned from 'selfsigned';
import { encodeAuthenticator, encodeField, FIELD } from '../lib/ntp-packet.js';
import { encodeRecord, readRecords } from '../lib/nts-ke.js';

const NTP_EPOCH = 2208988800;

export async function makeCertificate(overrides = {}) {
  return selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] },
    ],
    ...overrides,
  });
}

function writeTimestamp(packet, at, unixMs) {
  const seconds = Math.floor(unixMs / 1000);
  packet.writeUInt32BE((seconds + NTP_EPOCH) % 2 ** 32, at);
  packet.writeUInt32BE(Math.floor(((unixMs / 1000) % 1) * 2 ** 32), at + 4);
}

function findField(packet, wanted) {
  for (let at = 48; at < packet.length; at += packet.readUInt16BE(at + 2)) {
    if (packet.readUInt16BE(at) === wanted) return packet.subarray(at + 4, at + packet.readUInt16BE(at + 2));
  }
  return null;
}

/** `replies(makeReply, request)` returns the packets to send back for one request. */
export async function startFakeServer({ certificate, skewMs = 0, replies = (make) => [make()], records } = {}) {
  let keys = null;
  const requests = [];
  const udp = dgram.createSocket('udp4');
  udp.on('message', (request, peer) => {
    requests.push(request);
    const make = ({ stratum = 1, leap = 0, uniqueId = findField(request, FIELD.UNIQUE_ID), key = keys.s2c, protect = true, kiss } = {}) => {
      const header = Buffer.alloc(48);
      header[0] = (leap << 6) | (4 << 3) | 4;
      header[1] = stratum;
      if (kiss) header.write(kiss, 12, 'latin1');
      request.copy(header, 24, 40, 48);
      writeTimestamp(header, 32, Date.now() + skewMs);
      writeTimestamp(header, 40, Date.now() + skewMs);
      const covered = Buffer.concat([header, encodeField(FIELD.UNIQUE_ID, uniqueId)]);
      if (!protect) return covered;
      const freshCookie = encodeField(FIELD.COOKIE, randomBytes(64));
      return Buffer.concat([covered, encodeAuthenticator(key, covered, freshCookie)]);
    };
    for (const packet of replies(make, request)) udp.send(packet, peer.port, peer.address);
  });
  udp.bind(0, '127.0.0.1');
  await once(udp, 'listening');

  const ke = tls.createServer({ key: certificate.private, cert: certificate.cert, ALPNProtocols: ['ntske/1'], minVersion: 'TLSv1.3' });
  ke.on('tlsClientError', () => {}); // refused handshakes are the point of some tests
  ke.on('secureConnection', (socket) => {
    socket.on('error', () => {}); // the client closes as soon as it has what it needs
    let received = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      received = Buffer.concat([received, chunk]);
      if (!readRecords(received)) return;
      const exportKey = (direction) =>
        socket.exportKeyingMaterial(32, 'EXPORTER-network-time-security', Buffer.from([0, 0, 0, 15, direction]));
      keys = { c2s: exportKey(0), s2c: exportKey(1) };
      const port = Buffer.alloc(2);
      port.writeUInt16BE(udp.address().port);
      socket.end(
        records ??
          Buffer.concat([
            encodeRecord(1, true, Buffer.from([0, 0])),
            encodeRecord(4, true, Buffer.from([0, 15])),
            encodeRecord(5, false, randomBytes(64)),
            encodeRecord(5, false, randomBytes(64)),
            encodeRecord(6, false, Buffer.from('127.0.0.1')),
            encodeRecord(7, false, port),
            encodeRecord(0, true),
          ]),
      );
    });
  });
  ke.listen(0, 'localhost');
  await once(ke, 'listening');

  return {
    server: { host: 'localhost', port: ke.address().port, ca: certificate.cert },
    requests,
    keys: () => keys,
    close: () => {
      udp.close();
      ke.close();
    },
  };
}
