'use strict';
// The 6-digit code from an authenticator app (RFC 6238: SHA-1, a new code every 30 seconds).
const { createHmac, timingSafeEqual } = require('node:crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;
const MIN_SECRET_BYTES = 16;

// Authenticator secrets are written in "base32". Returns null for anything else or too short.
function decodeSecret(text) {
  if (typeof text !== 'string') return null;
  const clean = text.replace(/[\s=-]/g, '').toUpperCase();
  const bytes = [];
  let value = 0;
  let bits = 0;
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  return bytes.length >= MIN_SECRET_BYTES ? Buffer.from(bytes) : null;
}

function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac('sha1', secret).update(counter).digest();
  const offset = hash[hash.length - 1] & 0x0f;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// The 30-second step the code belongs to (now, or one either side for clocks that drift), or null.
// Steps up to `after` are refused, so a code cannot be used twice.
function matchingStep(code, secret, now, after = -1) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / STEP_MS);
  const found = [current, current - 1, current + 1]
    .find((step) => step > after && timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code)));
  return found === undefined ? null : found;
}

module.exports = { decodeSecret, codeAt, matchingStep };
