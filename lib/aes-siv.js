// AEAD_AES_SIV_CMAC_256 (RFC 5297), the algorithm every NTS server must support.
// Node's crypto module has no SIV mode, so it is assembled here from Node's own
// AES-CBC and AES-CTR. The tests check it against the RFC 5297 vectors.
import { createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto';

const BLOCK = 16;
const ZERO_BLOCK = Buffer.alloc(BLOCK);

export const KEY_LENGTH = 32;
export const TAG_LENGTH = BLOCK;

function xor(a, b) {
  const out = Buffer.allocUnsafe(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
  return out;
}

// Multiplication by x in GF(2^128), called dbl() in RFC 5297.
function double(block) {
  const out = Buffer.allocUnsafe(BLOCK);
  let carry = 0;
  for (let i = BLOCK - 1; i >= 0; i--) {
    out[i] = ((block[i] << 1) | carry) & 0xff;
    carry = block[i] >> 7;
  }
  out[BLOCK - 1] ^= 0x87 & -carry;
  return out;
}

// Appends a single 1 bit, then zeros up to the block size.
function pad(partial) {
  const out = Buffer.alloc(BLOCK);
  partial.copy(out);
  out[partial.length] = 0x80;
  return out;
}

function cbcLastBlock(key, data) {
  const cipher = createCipheriv('aes-128-cbc', key, ZERO_BLOCK).setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]).subarray(-BLOCK);
}

// AES-CMAC (RFC 4493).
export function cmac(key, message) {
  const k1 = double(cbcLastBlock(key, ZERO_BLOCK));
  const lastStart = message.length === 0 ? 0 : Math.floor((message.length - 1) / BLOCK) * BLOCK;
  const last = message.subarray(lastStart);
  const finalBlock = last.length === BLOCK ? xor(last, k1) : xor(pad(last), double(k1));
  return cbcLastBlock(key, Buffer.concat([message.subarray(0, lastStart), finalBlock]));
}

function s2v(key, headers, plaintext) {
  let d = cmac(key, ZERO_BLOCK);
  for (const header of headers) d = xor(double(d), cmac(key, header));
  if (plaintext.length >= BLOCK) {
    const split = plaintext.length - BLOCK;
    return cmac(key, Buffer.concat([plaintext.subarray(0, split), xor(plaintext.subarray(split), d)]));
  }
  return cmac(key, xor(double(d), pad(plaintext)));
}

function splitKey(key) {
  if (key.length !== KEY_LENGTH) throw new RangeError(`AES-SIV key must be ${KEY_LENGTH} bytes`);
  return [key.subarray(0, BLOCK), key.subarray(BLOCK)];
}

function counterFrom(tag) {
  const counter = Buffer.from(tag);
  counter[8] &= 0x7f;
  counter[12] &= 0x7f;
  return counter;
}

/** Encrypts and returns tag || ciphertext. The nonce is the last item in `headers`. */
export function sivSeal(key, headers, plaintext) {
  const [macKey, encKey] = splitKey(key);
  const tag = s2v(macKey, headers, plaintext);
  const cipher = createCipheriv('aes-128-ctr', encKey, counterFrom(tag));
  return Buffer.concat([tag, cipher.update(plaintext), cipher.final()]);
}

/** Returns the plaintext, or null when the data fails authentication. */
export function sivOpen(key, headers, sealed) {
  const [macKey, encKey] = splitKey(key);
  if (sealed.length < TAG_LENGTH) return null;
  const tag = sealed.subarray(0, TAG_LENGTH);
  const decipher = createDecipheriv('aes-128-ctr', encKey, counterFrom(tag));
  const plaintext = Buffer.concat([decipher.update(sealed.subarray(TAG_LENGTH)), decipher.final()]);
  return timingSafeEqual(tag, s2v(macKey, headers, plaintext)) ? plaintext : null;
}
