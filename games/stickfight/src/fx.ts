import type { EffectKind, StickState } from './types';

const MAX_EFFECTS = 220;

export interface EffectSpec {
  kind: EffectKind;
  x: number;
  y: number;
  life: number;
  color?: string;
  angle?: number;
  size?: number;
  extra?: number;
  text?: string;
}

export function addEffect(state: StickState, spec: EffectSpec): void {
  state.nextId += 1;
  state.effects.push({
    id: state.nextId,
    kind: spec.kind,
    x: spec.x,
    y: spec.y,
    tick: state.tick,
    life: spec.life,
    color: spec.color ?? '#141414',
    angle: spec.angle ?? 0,
    size: spec.size ?? 1,
    extra: spec.extra ?? 0,
    text: spec.text ?? '',
  });
  if (state.effects.length > MAX_EFFECTS) {
    state.effects.splice(0, state.effects.length - MAX_EFFECTS);
  }
}

export function pruneEffects(state: StickState): void {
  const tick = state.tick;
  let write = 0;
  for (let i = 0; i < state.effects.length; i++) {
    const effect = state.effects[i]!;
    if (tick - effect.tick <= effect.life) state.effects[write++] = effect;
  }
  state.effects.length = write;
}

/** Directional screen shake. Larger requests override smaller ones. */
export function shake(state: StickState, amount: number, dx = 0, dy = 0): void {
  if (amount > state.cam.shake) {
    state.cam.shake = Math.min(1.2, amount);
    state.cam.shakeX = dx;
    state.cam.shakeY = dy;
  }
}

export function hitstop(state: StickState, ticks: number): void {
  if (ticks > state.hitstop) state.hitstop = Math.min(10, ticks);
}

export function dust(state: StickState, x: number, y: number, dir: number, size = 1): void {
  addEffect(state, { kind: 'dust', x, y, life: 22, extra: dir, size, color: '#8a8272' });
}

const IMPACT_WORDS = ['POW!', 'WHAM!', 'BAM!', 'SMASH!', 'CRACK!', 'THWACK!'];

export function impactWord(state: StickState, seed: number): string {
  return IMPACT_WORDS[Math.abs(seed) % IMPACT_WORDS.length]!;
}
