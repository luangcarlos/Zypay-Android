'use strict';

// hash-wasm 4.13.0 incluído no aplicativo. Nenhuma senha fica em estado global.
importScripts('./vendor/argon2.umd.min.js');

self.onmessage = async ({ data: { password, salt } }) => {
  try {
    const hash = await hashwasm.argon2id({
      password, salt, memorySize: 65536, iterations: 3, parallelism: 1,
      hashLength: 32, outputType: 'binary'
    });
    self.postMessage(hash, [hash.buffer]);
  } catch {
    self.postMessage(null);
  } finally {
    password.fill(0);
  }
};
