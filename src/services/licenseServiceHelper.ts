// ─────────────────────────────────────────────
// Key generation & validation helpers
// ─────────────────────────────────────────────

export function rehyphenateKey(raw: string): string {
  const clean = raw.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  if (clean.startsWith('MUNYAKA')) {
    const remainder = clean.slice(7);
    const chunks: string[] = [];
    for (let i = 0; i < remainder.length; i += 4) {
      chunks.push(remainder.slice(i, i + 4));
    }
    while (chunks.length < 5) {
      chunks.push('0000');
    }
    return `MUNYAKA-${chunks[0]}-${chunks.slice(1).join('-')}`;
  }
  return raw;
}
