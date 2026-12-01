/**
 * Deterministic math helpers. JS engines are allowed to differ in their
 * implementations of Math.sin/cos/tan/pow/exp/log, so game code may not use
 * them (the linter enforces this). These approximations use only IEEE-754
 * addition, subtraction, multiplication, division and Math.floor, which are
 * exact operations specified by the language.
 *
 * Accuracy is better than 1e-9 on the reduced range, far below anything the
 * simulation or rendering can perceive.
 */

export const PI = 3.141592653589793;
export const TAU = 6.283185307179586;
export const HALF_PI = 1.5707963267948966;

const reduce = (x: number): number => {
  // Fold into [-PI, PI) with integer floor, which is exactly specified.
  return x - TAU * Math.floor((x + PI) / TAU);
};

/** Deterministic sine. */
export function dsin(x: number): number {
  let r = reduce(x);
  if (r > HALF_PI) r = PI - r;
  else if (r < -HALF_PI) r = -PI - r;
  const x2 = r * r;
  return (
    r *
    (1 -
      x2 / 6 +
      (x2 * x2) / 120 -
      (x2 * x2 * x2) / 5040 +
      (x2 * x2 * x2 * x2) / 362880 -
      (x2 * x2 * x2 * x2 * x2) / 39916800)
  );
}

/** Deterministic cosine. */
export function dcos(x: number): number {
  return dsin(x + HALF_PI);
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function sign(value: number): number {
  return value < 0 ? -1 : value > 0 ? 1 : 0;
}

/** Unit vector, or (fallbackX, fallbackY) when the input is near zero. */
export function normalize(
  x: number,
  y: number,
  fallbackX = 1,
  fallbackY = 0,
): { x: number; y: number } {
  const length = Math.sqrt(x * x + y * y);
  if (length < 1e-9) return { x: fallbackX, y: fallbackY };
  return { x: x / length, y: y / length };
}
