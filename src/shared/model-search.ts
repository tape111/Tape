/** Let “Astra6.3” match “GPT-6.3-Astra” in either the display name or the model ID. */
export function modelSearchTerms(value: string): string[] {
  const normalized = value.normalize('NFKC').trim().toLowerCase();
  return normalized.match(/[\p{L}]+|\d+(?:\.\d+)*/gu) ?? (normalized ? [normalized] : []);
}

export function matchesModelName(model: {id: string; label: string}, terms: readonly string[]): boolean {
  const text = (model.id + ' ' + model.label).normalize('NFKC').toLowerCase();
  return terms.every(term => text.includes(term));
}
