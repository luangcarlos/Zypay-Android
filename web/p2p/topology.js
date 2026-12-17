export const MAX_LINKS = 5;
export const MIN_LINKS = 3;

// Todos calculam o mesmo anel. Vizinhos de ambos os lados e um par oposto.
// Em redes ímpares grandes sobra um nó com 4 links. Até 6, a malha é completa.
export function targets(self, others, compact=false) {
  const ring = [self, ...others].sort();
  const i = ring.indexOf(self), n = ring.length;
  const preferred = new Set();
  const reserve = new Set();
  for (let d = 1; d <= Math.floor(n / 2); d++) {
    const set = d <= 2 ? preferred : reserve;
    set.add(ring[(i + d) % n]);
    set.add(ring[(i - d + n) % n]);
  }
  const half = Math.floor(n / 2);
  if ((!compact || n===6) && n >= 6 && i < 2 * half) {
    const opposite = ring[i < half ? i + half : i - half];
    preferred.add(opposite);
    reserve.delete(opposite);
  }
  return { preferred, reserve };
}
