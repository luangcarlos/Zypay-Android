// Prova de trabalho das identidades. SHA-256 em JavaScript puro, síncrono, para
// rodar num Web Worker (ou em fatias na página) e verificar com um único hash.
// v2: SHA-256('zy2-work-v2:' + id + ':' + contador) com WORK_BITS bits iniciais zero.
// v1 (12 bits) continua aceita durante a transição, mas conta como identidade fraca.
export const WORK_BITS = 24;
export const LEGACY_BITS = 12;

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const W = new Uint32Array(64);

function compress(state, block, offset) {
  for (let i = 0; i < 16; i++) {
    const j = offset + i * 4;
    W[i] = (block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3];
  }
  for (let i = 16; i < 64; i++) {
    const a = W[i - 15], b = W[i - 2];
    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
  }
  let [a, b, c, d, e, f, g, h] = state;
  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  return [(state[0] + a) | 0, (state[1] + b) | 0, (state[2] + c) | 0, (state[3] + d) | 0,
    (state[4] + e) | 0, (state[5] + f) | 0, (state[6] + g) | 0, (state[7] + h) | 0];
}

const ascii = text => Uint8Array.from(text, c => c.charCodeAt(0));

// Primeira palavra do SHA-256 da mensagem. O prefixo de 64 bytes é comprimido uma vez.
function first(prefixState, prefixLength, tail) {
  const total = prefixLength + tail.length;
  const blocks = tail.length + 9 > 64 ? 128 : 64;
  const buffer = new Uint8Array(blocks);
  buffer.set(tail);
  buffer[tail.length] = 0x80;
  const bits = total * 8;
  buffer[blocks - 4] = bits >>> 24; buffer[blocks - 3] = bits >>> 16; buffer[blocks - 2] = bits >>> 8; buffer[blocks - 1] = bits;
  let state = compress(prefixState, buffer, 0);
  if (blocks === 128) state = compress(state, buffer, 64);
  return state;
}

function prepare(version, id) {
  const prefix = ascii('zy2-work-' + version + ':' + id + ':');
  // 'zy2-work-vN:' tem 12 bytes e o ID 64: os primeiros 64 bytes formam um bloco fixo.
  return { state: compress(IV, prefix, 0), rest: prefix.slice(64), length: 64 };
}

export function leadingZeros(word) { return word === 0 ? 32 : Math.clz32(word); }

export function workBits(version, id, counter) {
  if (!/^[a-f0-9]{64}$/.test(id) || !Number.isInteger(counter) || counter < 0 || counter >= 2 ** 32) return 0;
  const p = prepare(version, id);
  const tail = new Uint8Array([...p.rest, ...ascii(String(counter))]);
  const state = first(p.state, p.length, tail);
  return state[0] === 0 ? 32 + leadingZeros(state[1]) : leadingZeros(state[0]);
}

// 2: prova atual, 1: prova antiga aceita na transição, 0: inválida.
export function proofLevel(id, counter) {
  if (workBits('v2', id, counter) >= WORK_BITS) return 2;
  return workBits('v1', id, counter) >= LEGACY_BITS ? 1 : 0;
}

// Busca síncrona num intervalo. Devolve o contador ou -1. A mensagem cabe em um
// bloco após o prefixo fixo; o laço reutiliza o mesmo buffer, sem alocações.
export function search(id, start, end, bits = WORK_BITS) {
  const p = prepare('v2', id);
  const mask = bits >= 32 ? 0xffffffff : (~0 << (32 - bits)) >>> 0;
  const block = new Uint8Array(64), w = new Int32Array(64), s = p.state, rest = p.rest.length;
  block.set(p.rest);
  let digits = '';
  for (let counter = start; counter < end; counter++) {
    const text = String(counter);
    if (text.length !== digits.length) {
      block.fill(0, rest);
      const total = (p.length + rest + text.length) * 8;
      block[rest + text.length] = 0x80;
      block[62] = total >>> 8; block[63] = total & 255;
    }
    digits = text;
    for (let i = 0; i < text.length; i++) block[rest + i] = text.charCodeAt(i);
    for (let i = 0; i < 16; i++) w[i] = (block[i * 4] << 24) | (block[i * 4 + 1] << 16) | (block[i * 4 + 2] << 8) | block[i * 4 + 3];
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      w[i] = (w[i - 16] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + w[i - 7] +
        (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
    }
    let a = s[0], b = s[1], c = s[2], d = s[3], e = s[4], f = s[5], g = s[6], h = s[7];
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) +
        ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) +
        ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    const h0 = (s[0] + a) | 0;
    if ((h0 & mask) === 0 && (bits <= 32 || ((s[1] + b) | 0) === 0 || leadingZeros((s[1] + b) | 0) >= bits - 32)) {
      if (workBits('v2', id, counter) >= Math.min(bits, 64)) return counter;
    }
  }
  return -1;
}
