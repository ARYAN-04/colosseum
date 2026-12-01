const CURATED = [
  '#e63946', // crimson
  '#1d4ed8', // cobalt
  '#15803d', // forest
  '#d97706', // amber
  '#7c3aed', // violet
  '#0f766e', // teal
  '#be185d', // magenta
  '#4338ca', // indigo
  '#b45309', // ochre
  '#0369a1', // cerulean
];

/** Deterministic high-contrast ink color for any unbounded seat ID (0..N). */
export function seatColor(seat: number): string {
  const idx = Math.abs(seat);
  if (idx < CURATED.length) return CURATED[idx]!;
  // Golden-angle hue stepping keeps arbitrary seat counts visually distinct.
  const hue = Math.round((idx * 137.508) % 360);
  return `hsl(${hue} 72% 38%)`;
}
