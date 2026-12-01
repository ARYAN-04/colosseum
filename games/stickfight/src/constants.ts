import { HALF_PI } from '@colosseum/sandbox';

export const ARENA = {
  groundHalfWidth: 12,
  groundHalfHeight: 0.5,
  killY: -5,
  platforms: [
    { x: -5.8, y: 3.4, halfWidth: 2.2, halfHeight: 0.18 },
    { x: 5.8, y: 3.4, halfWidth: 2.2, halfHeight: 0.18 },
  ],
  wallHalfWidth: 0.35,
  // Physics-only backing behind the visible wall. A thin wall can be squeezed
  // through when a fighter is pinned against it by an opponent.
  wallPhysicsHalfWidth: 2.5,
  wallHeight: 9,
  viewWidth: 24,
  viewHeight: 13.5,
  viewCenterY: 5.6,
} as const;

export const SPAWN = {
  x: 4.5,
  y: 1.05,
} as const;

export const BODY = {
  torsoHalfHeight: 0.44,
  torsoHalfWidth: 0.12,
  headRadius: 0.15,
  armHalfHeight: 0.14,
  armRadius: 0.05,
  swordHalfHeight: 0.45,
  swordRadius: 0.03,
  legHalfHeight: 0.24,
  legRadius: 0.035,
  legOffsetX: 0.15,
  legCenterY: -0.74,
  footHalfWidth: 0.085,
  footHalfHeight: 0.04,
  footCenterY: -1.01,
  shoulderOffsetY: 0.3,
  headOffsetY: 0.44,
  shoulderBackX: -0.06,
  shoulderFrontX: 0.08,
  jointHalfLength: 0.14,
} as const;

export const COMBAT = {
  maxHealth: 100,
  killsToWin: 5,
  attackTicks: 12,
  attackCooldownTicks: 28,
  hitStunTicks: 14,
  respawnTicks: 150,
  matchResetTicks: 360,
  swingVelocity: 6,
  swingTorqueFactor: 300,
} as const;

export const MOTOR = {
  neck: { stiffness: 800, damping: 80, pose: 0 },
  shoulder: { stiffness: 3000, damping: 300, pose: 0 },
  elbow: { stiffness: 3000, damping: 300, pose: 0 },
  // The sword rests horizontal, pointing at the opponent. The swing motor
  // rotates it down through the target instead of dragging the whole arm.
  wrist: { stiffness: 3000, damping: 300, pose: HALF_PI },
} as const;

export const MOVE = {
  speed: 4.8,
  groundControl: 0.28,
  airControl: 0.05,
  jumpVelocity: 7.2,
  uprightStiffness: 26,
  uprightDamping: 4.5,
  maxUprightTorque: 9,
} as const;

/** Seat 0 stands on the left facing right; seat 1 on the right facing left. */
export const sideOf = (seat: number): 1 | -1 => (seat % 2 === 0 ? 1 : -1);
export const spawnXOf = (seat: number, distance: number = SPAWN.x): number =>
  sideOf(seat) * -distance;
