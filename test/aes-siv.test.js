import { describe, expect, it } from 'vitest';
import { cmac, sivOpen, sivSeal } from '../lib/aes-siv.js';

const hex = (text) => Buffer.from(text.replaceAll(' ', ''), 'hex');

// RFC 5297, appendix A.
const VECTORS = [
  {
    name: 'A.1 deterministic, one header',
    key: 'fffefdfcfbfaf9f8f7f6f5f4f3f2f1f0 f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff',
    headers: ['101112131415161718191a1b1c1d1e1f2021222324252627'],
    plaintext: '112233445566778899aabbccddee',
    sealed: '85632d07c6e8f37f950acd320a2ecc93 40c02b9690c4dc04daef7f6afe5c',
  },
  {
    name: 'A.2 nonce based, two headers',
    key: '7f7e7d7c7b7a79787776757473727170 404142434445464748494a4b4c4d4e4f',
    headers: [
      '00112233445566778899aabbccddeeff deaddadadeaddadaffeeddccbbaa9988 7766554433221100',
      '102030405060708090a0',
      '09f911029d74e35bd84156c5635688c0',
    ],
    plaintext: '7468697320697320736f6d6520706c61 696e7465787420746f20656e63727970 74207573696e67205349562d414553',
    sealed:
      '7bdb6e3b432667eb06f4d14bff2fbd0f cb900f2fddbe404326601965c889bf17 dba77ceb094fa663b7a3f748ba8af829 ea64ad544a272e9c485b62a3fd5c0d',
  },
];

describe('AES-CMAC, RFC 4493 vectors', () => {
  const key = hex('2b7e151628aed2a6abf7158809cf4f3c');
  it.each([
    ['empty', '', 'bb1d6929e95937287fa37d129b756746'],
    ['16 bytes', '6bc1bee22e409f96e93d7e117393172a', '070a16b46b4d4144f79bdd9dd04a287c'],
    ['40 bytes', '6bc1bee22e409f96e93d7e117393172a ae2d8a571e03ac9c9eb76fac45af8e51 30c81c46a35ce411', 'dfa66747de9ae63030ca32611497c827'],
  ])('%s', (_name, message, expected) => {
    expect(cmac(key, hex(message)).toString('hex')).toBe(expected);
  });
});

describe.each(VECTORS)('AES-SIV, RFC 5297 $name', ({ key, headers, plaintext, sealed }) => {
  const parts = headers.map(hex);

  it('seals to the published bytes', () => {
    expect(sivSeal(hex(key), parts, hex(plaintext)).toString('hex')).toBe(hex(sealed).toString('hex'));
  });

  it('opens the published bytes', () => {
    expect(sivOpen(hex(key), parts, hex(sealed)).toString('hex')).toBe(hex(plaintext).toString('hex'));
  });

  it('refuses a change to any single byte of the sealed data', () => {
    for (let i = 0; i < hex(sealed).length; i++) {
      const changed = hex(sealed);
      changed[i] ^= 1;
      expect(sivOpen(hex(key), parts, changed)).toBeNull();
    }
  });

  it('refuses a changed header', () => {
    const changed = parts.map((part) => Buffer.from(part));
    changed[0][0] ^= 1;
    expect(sivOpen(hex(key), changed, hex(sealed))).toBeNull();
  });
});

it('refuses data shorter than a tag, and a key of the wrong size', () => {
  expect(sivOpen(Buffer.alloc(32), [], Buffer.alloc(15))).toBeNull();
  expect(() => sivSeal(Buffer.alloc(16), [], Buffer.alloc(0))).toThrow(RangeError);
});
