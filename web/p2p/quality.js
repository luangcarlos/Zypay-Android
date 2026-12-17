// Somente observações locais afetam a preferência. Nunca aceitar notas dos pares.
export class Quality {
  constructor(saved) {
    this.rows = new Map(saved || []);
    this.dirty = false;
  }

  change(id, value, rtt) {
    const now = Date.now();
    const entry = this.rows.get(id) || { score: 0, updated: now, rtt: null };
    const decay = Math.pow(0.5, (now - entry.updated) / 3600000);
    entry.score = Math.max(-20, Math.min(10, entry.score * Math.min(1, decay) + value));
    if (rtt !== undefined) entry.rtt = Math.max(1, Math.round(entry.rtt ? entry.rtt * .75 + rtt * .25 : rtt));
    entry.updated = now;
    this.rows.delete(id);
    this.rows.set(id, entry);
    if (this.rows.size > 512) this.rows.delete(this.rows.keys().next().value);
    this.dirty = true;
    return entry;
  }

  sample(id, milliseconds) { this.change(id, 1, milliseconds); }
  failure(id) { this.change(id, -3); }
  // Isolamento progressivo: 1, 5, 25 e 125 minutos. Reincidentes não voltam logo à malha.
  violation(id) {
    const row = this.change(id, -10);
    if (row.score <= -10 && !(row.until > Date.now())) {
      row.strikes = Math.min(4, (row.strikes || 0) + 1);
      row.until = Date.now() + 60000 * 5 ** (row.strikes - 1);
    }
  }
  blocked(id) { return this.rows.get(id)?.until > Date.now(); }

  rank(ids) {
    const cost = id => {
      const row = this.rows.get(id);
      if (!row || Date.now() - row.updated > 3600000) return 250;
      return (row.rtt ?? 250) - 30 * row.score;
    };
    return ids.filter(id => !this.blocked(id)).sort((a, b) => cost(a) - cost(b));
  }

  flush(node) {
    if (this.dirty) node.save('local', 'quality', [...this.rows]);
    this.dirty = false;
  }
}
