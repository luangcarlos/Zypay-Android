import { search } from './work.js';

// Faixa de contadores por mensagem. A página divide o trabalho entre os núcleos.
self.onmessage = ({ data: { id, start, end, bits } }) => {
  self.postMessage({ start, found: search(id, start, end, bits) });
};
