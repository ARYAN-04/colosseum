import type { AttackKind, WeaponKind } from './types';

export const PALETTE = [
  '#e63946',
  '#1d4ed8',
  '#15803d',
  '#d97706',
  '#7c3aed',
  '#0f766e',
  '#be185d',
  '#4338ca',
  '#b45309',
  '#0369a1',
] as const;

/** Same mapping as the host shell, so HUD chips and fighters always agree. */
export function seatColor(seat: number): string {
  const idx = Math.abs(seat);
  if (idx < PALETTE.length) return PALETTE[idx]!;
  const hue = Math.round((idx * 137.508) % 360);
  return `hsl(${hue} 72% 38%)`;
}

export const INK = '#141414';
export const PAPER = '#f6f2e8';
export const GOLD = '#f2b705';
export const BLOOD = '#d62828';

/** Fixed semantic collision bits. Self-hits are filtered in code by handle. */
export const GROUP_WORLD = 0x0001;
export const GROUP_FIGHTER = 0x0002;
export const GROUP_LIMB = 0x0004;
export const GROUP_ITEM = 0x0008;
export const GROUP_HAZARD = 0x0010;

const groups = (member: number, filter: number): number =>
  ((member << 16) | filter) >>> 0;

export const WORLD_GROUPS = groups(
  GROUP_WORLD,
  GROUP_WORLD | GROUP_FIGHTER | GROUP_LIMB | GROUP_ITEM,
);
export const FIGHTER_GROUPS = groups(GROUP_FIGHTER, GROUP_WORLD | GROUP_FIGHTER);
export const LIMB_GROUPS = groups(GROUP_LIMB, GROUP_WORLD | GROUP_LIMB);
export const ITEM_GROUPS = groups(GROUP_ITEM, GROUP_WORLD);
/** Query groups: rays that only see terrain. */
export const TERRAIN_QUERY = groups(GROUP_FIGHTER, GROUP_WORLD);
/** Query groups: rays that see terrain and other fighters (head stomps). */
export const STAND_QUERY = groups(GROUP_FIGHTER, GROUP_WORLD | GROUP_FIGHTER);

export const BODY = {
  capsuleHalf: 0.48,
  radius: 0.26,
  /** Body origin to feet. */
  footY: 0.74,
  headY: 0.56,
  headR: 0.2,
  shoulderY: 0.3,
  hipY: -0.1,
  limb: 0.17,
  gravityScale: 1.65,
} as const;

export const MOVE = {
  runSpeed: 7.6,
  groundAccel: 0.34,
  groundDecel: 0.4,
  airAccel: 0.14,
  jumpVelocity: 13.4,
  doubleJumpVelocity: 12.6,
  jumpCut: 0.5,
  coyoteTicks: 6,
  wallCoyoteTicks: 6,
  bufferTicks: 7,
  maxFall: 23,
  fastFall: 28,
  wallSlide: 2.6,
  wallClimbX: 4.0,
  wallClimbY: 13.6,
  wallClimbLockTicks: 4,
  wallJumpX: 8.8,
  wallJumpY: 12.8,
  wallLockTicks: 8,
  dashSpeed: 18,
  dashTicks: 9,
  dashCooldown: 32,
  dashIframes: 8,
  blockSpeed: 0.3,
  padVelocity: 21,
} as const;

export const RULES = {
  maxHealth: 220,
  winsToMatch: 5,
  practiceRespawn: 90,
  koHold: 132,
  victoryHold: 240,
  roundIntro: 70,
  killCreditTicks: 300,
  maxItems: 5,
  dropMin: 330,
  dropMax: 560,
  attractRotate: 420,
} as const;

export interface AttackDef {
  windup: number;
  active: number;
  recovery: number;
  damage: number;
  knockback: number;
  lift: number;
  reach: number;
  /** Arc start/end relative to the aim angle (radians, + = up when facing right). */
  arcFrom: number;
  arcTo: number;
  hitstop: number;
  shake: number;
  disarm: boolean;
  guardBreak: boolean;
  tumble: boolean;
}

const atk = (d: AttackDef): AttackDef => d;

export const ATTACKS: Record<Exclude<AttackKind, '' | 'shoot'>, AttackDef> = {
  jab: atk({ windup: 2, active: 4, recovery: 7, damage: 7, knockback: 6.5, lift: 2.2, reach: 1.05, arcFrom: 0.7, arcTo: -0.5, hitstop: 2, shake: 0.08, disarm: false, guardBreak: false, tumble: false }),
  cross: atk({ windup: 2, active: 4, recovery: 8, damage: 8, knockback: 7.5, lift: 2.6, reach: 1.1, arcFrom: 0.7, arcTo: -0.5, hitstop: 3, shake: 0.1, disarm: false, guardBreak: false, tumble: false }),
  kick: atk({ windup: 4, active: 5, recovery: 15, damage: 12, knockback: 13, lift: 4.5, reach: 1.25, arcFrom: 0.8, arcTo: -0.7, hitstop: 5, shake: 0.22, disarm: true, guardBreak: false, tumble: true }),
  uppercut: atk({ windup: 3, active: 5, recovery: 14, damage: 11, knockback: 6, lift: 13, reach: 1.15, arcFrom: 0.9, arcTo: -0.9, hitstop: 4, shake: 0.18, disarm: false, guardBreak: false, tumble: true }),
  stomp: atk({ windup: 3, active: 7, recovery: 12, damage: 12, knockback: 5, lift: -14, reach: 1.15, arcFrom: 0.9, arcTo: -0.9, hitstop: 4, shake: 0.2, disarm: true, guardBreak: false, tumble: true }),
  sword: atk({ windup: 3, active: 6, recovery: 11, damage: 23, knockback: 11, lift: 4, reach: 1.95, arcFrom: 1.9, arcTo: -1.0, hitstop: 4, shake: 0.22, disarm: false, guardBreak: false, tumble: false }),
  spear: atk({ windup: 6, active: 6, recovery: 15, damage: 21, knockback: 13, lift: 3.5, reach: 2.75, arcFrom: 0.28, arcTo: -0.28, hitstop: 4, shake: 0.24, disarm: false, guardBreak: false, tumble: false }),
  hammer: atk({ windup: 16, active: 6, recovery: 20, damage: 36, knockback: 22, lift: 9, reach: 2.0, arcFrom: 2.3, arcTo: -0.8, hitstop: 7, shake: 0.6, disarm: true, guardBreak: true, tumble: true }),
};

export interface WeaponDef {
  name: string;
  ammo: number;
  thrownDamage: number;
  thrownKnockback: number;
  length: number;
  weight: number;
}

export const WEAPONS: Record<WeaponKind, WeaponDef> = {
  sword: { name: 'KATANA', ammo: 0, thrownDamage: 30, thrownKnockback: 12, length: 1.3, weight: 1 },
  spear: { name: 'SPEAR', ammo: 0, thrownDamage: 38, thrownKnockback: 14, length: 1.9, weight: 1.1 },
  hammer: { name: 'HAMMER', ammo: 0, thrownDamage: 42, thrownKnockback: 20, length: 1.25, weight: 1.8 },
  knives: { name: 'KNIVES', ammo: 6, thrownDamage: 16, thrownKnockback: 8, length: 0.55, weight: 0.6 },
  blaster: { name: 'BLASTER', ammo: 9, thrownDamage: 14, thrownKnockback: 8, length: 0.7, weight: 0.8 },
};

export const WEAPON_KINDS: readonly WeaponKind[] = [
  'sword',
  'spear',
  'hammer',
  'knives',
  'blaster',
];

export const RANGED = {
  knife: { speed: 27, gravity: 6, damage: 17, knockback: 7, cooldown: 13, life: 80 },
  bullet: { speed: 46, gravity: 0, damage: 13, knockback: 8.5, cooldown: 11, life: 50 },
} as const;

export const GUARD = {
  parryWindow: 10,
  parryLock: 22,
  parryStun: 36,
  blockDamage: 0.25,
  blockKnockback: 0.35,
} as const;

export const THROW = {
  speed: 24,
  spin: 22,
  dangerTicks: 70,
  minDangerSpeed: 7,
  pickupRadius: 1.1,
  pickupLock: 30,
} as const;
