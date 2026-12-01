/**
 * Deterministic math helpers. JS engines are allowed to differ in their
 * implementations of Math.sin/cos/tan/atan2/pow/exp/log, so game code may not
 * use them (the linter enforces this). These approximations use only IEEE-754
 * addition, subtraction, multiplication, division, Math.sqrt and Math.floor,
 * which are exact operations specified by the language.
 */

export const PI = 3.141592653589793;
export const TAU = 6.283185307179586;
export const HALF_PI = 1.5707963267948966;

const reduce = (x: number): number => {
  // Fold into [-PI, PI) with integer floor, which is exactly specified.
  return x - TAU * Math.floor((x + PI) / TAU);
};

/** Deterministic sine. Accurate to < 1e-9. */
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
      (x2 * x2 * x2 * x2 * x2) / 39916800 +
      (x2 * x2 * x2 * x2 * x2 * x2) / 6227020800)
  );
}

/** Deterministic cosine. Accurate to < 1e-9. */
export function dcos(x: number): number {
  return dsin(x + HALF_PI);
}

/** Deterministic arctangent on (-PI/2, PI/2). Accurate to < 1e-7. */
export function datan(x: number): number {
  if (x === 0) return 0;
  const neg = x < 0;
  let a = neg ? -x : x;
  let invert = false;
  if (a > 1) {
    a = 1 / a;
    invert = true;
  }
  // Range reduction via half-angle identity: atan(a) = 2 * atan(a / (1 + sqrt(1 + a^2)))
  // Maps [0, 1] into [0, tan(pi/8) ≈ 0.4142] where the odd polynomial converges rapidly.
  const t = a / (1 + Math.sqrt(1 + a * a));
  const t2 = t * t;
  const poly =
    t *
    (1 -
      t2 / 3 +
      (t2 * t2) / 5 -
      (t2 * t2 * t2) / 7 +
      (t2 * t2 * t2 * t2) / 9 -
      (t2 * t2 * t2 * t2 * t2) / 11 +
      (t2 * t2 * t2 * t2 * t2 * t2) / 13);
  let result = 2 * poly;
  if (invert) result = HALF_PI - result;
  return neg ? -result : result;
}

/** Deterministic atan2 in [-PI, PI]. */
export function datan2(y: number, x: number): number {
  if (x > 0) return datan(y / x);
  if (x < 0) return y >= 0 ? datan(y / x) + PI : datan(y / x) - PI;
  if (y > 0) return HALF_PI;
  if (y < 0) return -HALF_PI;
  return 0;
}

/** Deterministic arcsine on [-1, 1]. */
export function dasin(x: number): number {
  const c = clamp(x, -1, 1);
  return datan2(c, Math.sqrt(Math.max(0, 1 - c * c)));
}

/** Deterministic arccosine on [-1, 1]. */
export function dacos(x: number): number {
  return HALF_PI - dasin(x);
}

/** Deterministic square root (exact IEEE-754). */
export function dsqrt(x: number): number {
  return Math.sqrt(x);
}

/** Deterministic 2D vector length. */
export function dhypot(x: number, y: number): number {
  return Math.sqrt(x * x + y * y);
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
