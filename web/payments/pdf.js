// Comprovante em PDF gerado no próprio aparelho (sem biblioteca e sem servidor).
// Texto em Helvetica (WinAnsi), páginas A4, quebra automática das linhas longas.
const W = 595, H = 842, M = 40;
const latin = s => Array.from(String(s), c => {
  const n = c.codePointAt(0);
  return n < 32 ? ' ' : n < 256 ? c : c === '€' ? '\x80' : c === '–' || c === '—' || c === '−' ? '-' : c === '•' ? '\x95' : '?';
}).join('');
const escape = s => latin(s).replace(/[\\()]/g, m => '\\' + m);
// Quebra por largura aproximada (Helvetica até ~0,58 em por caractere; hashes sem espaços são cortados).
function wrap(text, size, width) {
  const max = Math.max(8, Math.floor(width / (size * 0.58)));
  const out = [];
  for (const para of latin(text).split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      let w = word;
      while (w.length > max) { if (line) { out.push(line); line = ''; } out.push(w.slice(0, max)); w = w.slice(max); }
      if (!line) line = w;
      else if ((line + ' ' + w).length <= max) line += ' ' + w;
      else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

// title: título; lines: [[rótulo, valor]] ou ['# Seção']; footer: texto final.
// logo (opcional): { width, height, data } com pixels RGB já sobre fundo branco; deflate: true se data vier
// comprimido (FlateDecode). Desenhado no topo no lugar do texto "Zypay" (pedido do Luan, 18/12).
export function receiptPdf({ title, subtitle = '', lines = [], footer = '', logo = null }) {
  const pages = [];
  let ops = [], y = H - M;
  const newPage = () => { if (ops.length) pages.push(ops.join('\n')); ops = []; y = H - M; };
  const text = (s, x, size, bold = false, color = '0 0 0') => {
    ops.push(`BT ${color} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${x} ${y} Td (${escape(s)}) Tj ET`);
  };
  const need = h => { if (y - h < M) newPage(); };
  if (logo) {
    const lw = 130, lh = Math.round(lw * logo.height / logo.width * 100) / 100;
    ops.push(`q ${lw} 0 0 ${lh} ${M} ${y - lh + 16} cm /Im1 Do Q`); y -= lh + 10;
  } else { text('Zypay', M, 22, true, '0.36 0.18 0.85'); y -= 28; }
  text(title, M, 15, true); y -= 18;
  if (subtitle) { for (const l of wrap(subtitle, 11, W - 2 * M)) { text(l, M, 11); y -= 14; } }
  y -= 6;
  ops.push(`0.85 0.85 0.85 RG 0.8 w ${M} ${y} m ${W - M} ${y} l S`); y -= 16;
  const labelW = 150;
  for (const item of lines) {
    if (typeof item === 'string') {
      need(30); y -= 6; text(item.replace(/^#\s*/, ''), M, 11.5, true, '0.36 0.18 0.85'); y -= 16; continue;
    }
    const [label, value] = item;
    const rows = wrap(value ?? '', 9.5, W - 2 * M - labelW);
    const labels = wrap(label, 9.5, labelW - 10);
    const h = Math.max(rows.length, labels.length) * 12 + 4;
    need(h);
    const top = y;
    labels.forEach((l, i) => { y = top - i * 12; text(l, M, 9.5, false, '0.35 0.35 0.35'); });
    rows.forEach((l, i) => { y = top - i * 12; text(l, M + labelW, 9.5, true); });
    y = top - h;
  }
  if (footer) { y -= 10; for (const l of wrap(footer, 8, W - 2 * M)) { need(12); text(l, M, 8, false, '0.4 0.4 0.4'); y -= 10; } }
  newPage();
  // Objetos: 1 catálogo, 2 páginas, 3 e 4 fontes, 5 logo (se houver), depois pares (página, conteúdo).
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'];
  let xobj = '';
  if (logo) {
    const bytes = Array.from(logo.data, b => String.fromCharCode(b)).join('');
    objs.push(`<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8${logo.deflate ? ' /Filter /FlateDecode' : ''} /Length ${bytes.length} >>\nstream\n${bytes}\nendstream`);
    xobj = ` /XObject << /Im1 ${objs.length} 0 R >>`;
  }
  const kids = [];
  for (const content of pages) {
    const p = objs.length + 1;
    kids.push(p + ' 0 R');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobj} >> /Contents ${p + 1} 0 R >>`);
    objs.push(`<< /Length ${latin(content).length} >>\nstream\n${content}\nendstream`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let body = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Blob([Uint8Array.from(body, c => c.charCodeAt(0))], { type: 'application/pdf' });
}
