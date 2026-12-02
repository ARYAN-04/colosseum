import {
  clamp,
  dcos,
  dsin,
  type RapierApi,
} from '@colosseum/sandbox';
import type { RigidBody, World } from '@dimforge/rapier2d-deterministic-compat';
import {
  BODY,
  FIGHTER_GROUPS,
  LIMB_GROUPS,
  RULES,
  seatColor,
  STAND_QUERY,
  TERRAIN_QUERY,
} from './constants';
import type { FighterState } from './types';

type SeatKindLike = 'human' | 'bot';

export interface Phys {
  rapier: RapierApi;
  world: World;
}

export function createFighter(
  phys: Phys,
  seat: number,
  kind: SeatKindLike,
  label: string,
  x: number,
  feetY: number,
): FighterState {
  const body = phys.world.createRigidBody(
    phys.rapier.RigidBodyDesc.dynamic()
      .setTranslation(x, feetY + BODY.footY)
      .setGravityScale(BODY.gravityScale)
      .setLinearDamping(0)
      .setAngularDamping(0.4)
      .setCcdEnabled(true)
      .setCanSleep(false),
  );
  const capsule = phys.world.createCollider(
    phys.rapier.ColliderDesc.capsule(BODY.capsuleHalf, BODY.radius)
      .setFriction(0)
      .setFrictionCombineRule(phys.rapier.CoefficientCombineRule.Min)
      .setRestitution(0)
      .setDensity(1.2)
      .setCollisionGroups(FIGHTER_GROUPS),
    body,
  );
  const chest = phys.world.createCollider(
    phys.rapier.ColliderDesc.capsule(0.2, 0.12)
      .setTranslation(0, 0.1)
      .setFriction(0.7)
      .setRestitution(0.1)
      .setDensity(1.2)
      .setCollisionGroups(LIMB_GROUPS)
      .setEnabled(false),
    body,
  );
  const facing: 1 | -1 = x > 0 ? -1 : 1;
  const y = feetY + BODY.footY;
  return {
    seat,
    kind,
    label,
    color: seatColor(seat),
    active: true,
    alive: true,
    health: RULES.maxHealth,
    score: 0,
    kills: 0,
    deaths: 0,
    rig: {
      torso: body.handle as number,
      parts: [],
      capsule: capsule.handle as number,
      chest: chest.handle as number,
    },
    x,
    y,
    vx: 0,
    vy: 0,
    angle: 0,
    facing,
    faceBlend: facing,
    runPhase: 0,
    grounded: false,
    groundTick: -999,
    groundCollider: -1,
    wallDir: 0,
    wallTick: -999,
    lastWallDir: 0,
    landTick: -999,
    jumpTick: -999,
    jumpCut: true,
    airJumpsLeft: 1,
    airDashUsed: false,
    controlLockUntil: -1,
    prevButtons: 0,
    pressJump: -999,
    pressAttack: -999,
    pressGuard: -999,
    pressDash: -999,
    pressThrow: -999,
    heldButtons: 0,
    moveX: 0,
    moveY: 0,
    dashStart: -999,
    dashUntil: -1,
    dashCooldownUntil: -1,
    invulnUntil: -1,
    dashDirX: 0,
    dashDirY: 0,
    atk: '',
    atkStart: -999,
    atkDirX: 1,
    atkDirY: 0,
    atkSwing: 1,
    atkHits: [],
    atkCombo: 0,
    atkQueued: false,
    guardStart: -1,
    guarding: false,
    parryUntil: -1,
    parryLockUntil: -1,
    parryFlashTick: -999,
    stunUntil: -1,
    tumble: false,
    hurtTick: -999,
    lastHitBy: -1,
    lastHitTick: -999,
    weapon: '',
    ammo: 0,
    fireCooldownUntil: -1,
    pickupLockItem: -1,
    pickupLockUntil: -1,
    respawnAt: -1,
    deathTick: -999,
    scarf: [x, y + 0.6, x, y + 0.6, x, y + 0.6],
    trail: [],
    bot: null,
  };
}

/** Places a fighter at a spawn point, fully reset and upright. */
export function spawnFighter(
  phys: Phys,
  f: FighterState,
  x: number,
  feetY: number,
  tick: number,
): void {
  removeRagdoll(phys, f);
  const body = phys.world.getRigidBody(f.rig.torso);
  const y = feetY + BODY.footY;
  if (body) {
    body.setEnabled(true);
    body.setTranslation({ x, y }, true);
    body.setRotation(0, true);
    body.setLinvel({ x: 0, y: 0 }, true);
    body.setAngvel(0, true);
    body.setGravityScale(BODY.gravityScale, true);
  }
  f.alive = true;
  f.health = RULES.maxHealth;
  f.x = x;
  f.y = y;
  f.vx = 0;
  f.vy = 0;
  f.angle = 0;
  f.facing = x > 0 ? -1 : 1;
  f.faceBlend = f.facing;
  f.grounded = false;
  f.groundTick = -999;
  f.groundCollider = -1;
  f.wallDir = 0;
  f.wallTick = -999;
  f.lastWallDir = 0;
  f.jumpTick = -999;
  f.jumpCut = true;
  f.airJumpsLeft = 1;
  f.airDashUsed = false;
  f.controlLockUntil = -1;
  f.dashUntil = -1;
  f.dashCooldownUntil = -1;
  f.invulnUntil = tick + 50;
  f.atk = '';
  f.atkHits = [];
  f.atkCombo = 0;
  f.atkQueued = false;
  f.guarding = false;
  f.guardStart = -1;
  f.parryUntil = -1;
  f.parryLockUntil = -1;
  f.stunUntil = -1;
  f.tumble = false;
  f.lastHitBy = -1;
  f.lastHitTick = -999;
  f.weapon = '';
  f.ammo = 0;
  f.respawnAt = -1;
  f.scarf = [x, y + 0.6, x, y + 0.6, x, y + 0.6];
  f.trail = [];
}

/** Hides a fighter that waits for the next round. */
export function parkFighter(phys: Phys, f: FighterState): void {
  removeRagdoll(phys, f);
  phys.world.getRigidBody(f.rig.torso)?.setEnabled(false);
  f.alive = false;
  f.active = false;
  f.weapon = '';
  f.ammo = 0;
  f.trail = [];
}

export function removeFighterBodies(phys: Phys, f: FighterState): void {
  removeRagdoll(phys, f);
  const body = phys.world.getRigidBody(f.rig.torso);
  if (body) phys.world.removeRigidBody(body);
}

export function removeRagdoll(phys: Phys, f: FighterState): void {
  for (const handle of f.rig.parts) {
    const part = phys.world.getRigidBody(handle);
    if (part) phys.world.removeRigidBody(part);
  }
  f.rig.parts = [];
  phys.world.getCollider(f.rig.capsule)?.setEnabled(true);
  phys.world.getCollider(f.rig.chest)?.setEnabled(false);
}

interface PartSpec {
  lx: number;
  ly: number;
  half: number;
  radius: number;
  parent: number;
  pax: number;
  pay: number;
  cay: number;
  lo: number;
  hi: number;
}

const L = BODY.limb;

/** Index -1 = torso. Anchors are local to parent/child (child anchor x = 0). */
const PARTS: readonly PartSpec[] = [
  { lx: 0, ly: 0.56, half: 0, radius: 0.19, parent: -1, pax: 0, pay: 0.36, cay: -0.19, lo: -0.7, hi: 0.7 },
  { lx: -0.04, ly: 0.3 - L, half: L, radius: 0.055, parent: -1, pax: -0.04, pay: 0.3, cay: L, lo: -3, hi: 3 },
  { lx: -0.04, ly: 0.3 - 3 * L, half: L, radius: 0.05, parent: 1, pax: 0, pay: -L, cay: L, lo: -2.5, hi: 0.1 },
  { lx: 0.04, ly: 0.3 - L, half: L, radius: 0.055, parent: -1, pax: 0.04, pay: 0.3, cay: L, lo: -3, hi: 3 },
  { lx: 0.04, ly: 0.3 - 3 * L, half: L, radius: 0.05, parent: 3, pax: 0, pay: -L, cay: L, lo: -2.5, hi: 0.1 },
  { lx: -0.06, ly: -0.1 - L, half: L, radius: 0.065, parent: -1, pax: -0.06, pay: -0.1, cay: L, lo: -1.9, hi: 1.9 },
  { lx: -0.06, ly: -0.1 - 3 * L, half: L, radius: 0.06, parent: 5, pax: 0, pay: -L, cay: L, lo: -0.1, hi: 2.3 },
  { lx: 0.06, ly: -0.1 - L, half: L, radius: 0.065, parent: -1, pax: 0.06, pay: -0.1, cay: L, lo: -1.9, hi: 1.9 },
  { lx: 0.06, ly: -0.1 - 3 * L, half: L, radius: 0.06, parent: 7, pax: 0, pay: -L, cay: L, lo: -0.1, hi: 2.3 },
];

/**
 * Converts the standing fighter into a jointed ragdoll that keeps its
 * momentum plus a launch velocity.
 */
export function createRagdoll(
  phys: Phys,
  f: FighterState,
  launchX: number,
  launchY: number,
  spin: number,
): void {
  const torso = phys.world.getRigidBody(f.rig.torso);
  if (!torso || f.rig.parts.length > 0) return;
  phys.world.getCollider(f.rig.capsule)?.setEnabled(false);
  phys.world.getCollider(f.rig.chest)?.setEnabled(true);
  torso.setGravityScale(1.3, true);
  const pos = torso.translation();
  const angle = torso.rotation();
  const c = dcos(angle);
  const s = dsin(angle);
  const vel = torso.linvel();
  const vx = vel.x + launchX;
  const vy = vel.y + launchY;
  torso.setLinvel({ x: vx, y: vy }, true);
  torso.setAngvel(spin, true);
  const bodies: RigidBody[] = [];
  const mirror = f.facing;
  for (let i = 0; i < PARTS.length; i++) {
    const spec = PARTS[i]!;
    const lx = spec.lx * mirror;
    const wx = pos.x + lx * c - spec.ly * s;
    const wy = pos.y + lx * s + spec.ly * c;
    const body = phys.world.createRigidBody(
      phys.rapier.RigidBodyDesc.dynamic()
        .setTranslation(wx, wy)
        .setRotation(angle)
        .setLinvel(vx * (0.9 + i * 0.02), vy * (0.9 + (i % 3) * 0.05))
        .setAngvel(spin * 0.5)
        .setGravityScale(1.3)
        .setLinearDamping(0.05)
        .setAngularDamping(1.2)
        .setCanSleep(false),
    );
    const shape =
      spec.half === 0
        ? phys.rapier.ColliderDesc.ball(spec.radius)
        : phys.rapier.ColliderDesc.capsule(spec.half, spec.radius);
    phys.world.createCollider(
      shape
        .setDensity(i === 0 ? 1.5 : 1)
        .setFriction(0.8)
        .setRestitution(0.15)
        .setCollisionGroups(LIMB_GROUPS),
      body,
    );
    const parent = spec.parent < 0 ? torso : bodies[spec.parent]!;
    const data = phys.rapier.JointData.revolute(
      { x: spec.pax * mirror, y: spec.pay },
      { x: 0, y: spec.cay },
    );
    data.limitsEnabled = true;
    const lo = mirror > 0 ? spec.lo : -spec.hi;
    const hi = mirror > 0 ? spec.hi : -spec.lo;
    data.limits = [lo, hi];
    phys.world.createImpulseJoint(data, parent, body, true);
    bodies.push(body);
  }
  f.rig.parts = bodies.map((b) => b.handle as number);
}

/** Pushes every body of a corpse. */
export function pushRagdoll(phys: Phys, f: FighterState, vx: number, vy: number): void {
  const handles = [f.rig.torso, ...f.rig.parts];
  for (const handle of handles) {
    const body = phys.world.getRigidBody(handle);
    if (!body || !body.isEnabled()) continue;
    const v = body.linvel();
    body.setLinvel({ x: v.x + vx, y: v.y + vy }, true);
  }
}

export interface Senses {
  grounded: boolean;
  groundCollider: number;
  wallDir: number;
}

export function sense(phys: Phys, f: FighterState, body: RigidBody): Senses {
  const pos = body.translation();
  const out: Senses = { grounded: false, groundCollider: -1, wallDir: 0 };
  if (Math.abs(f.angle) < 0.7) {
    for (const ox of [-0.17, 0, 0.17]) {
      const ray = new phys.rapier.Ray({ x: pos.x + ox, y: pos.y - 0.45 }, { x: 0, y: -1 });
      const hit = phys.world.castRayAndGetNormal(
        ray,
        0.37,
        true,
        undefined,
        STAND_QUERY,
        undefined,
        body,
      );
      if (hit && hit.normal.y > 0.55) {
        out.grounded = true;
        out.groundCollider = hit.collider.handle as number;
        break;
      }
    }
  }
  for (const dir of [-1, 1]) {
    let touching = false;
    for (const oy of [-0.45, 0, 0.35]) {
      const ray = new phys.rapier.Ray({ x: pos.x, y: pos.y + oy }, { x: dir, y: 0 });
      const hit = phys.world.castRayAndGetNormal(
        ray,
        BODY.radius + 0.18,
        true,
        undefined,
        TERRAIN_QUERY,
        undefined,
        body,
      );
      if (hit && Math.abs(hit.normal.x) > 0.65) {
        touching = true;
        break;
      }
    }
    if (touching) out.wallDir = dir;
  }
  return out;
}

/** Ground probe used by bots: distance to terrain straight below a point. */
export function groundBelow(
  phys: Phys,
  x: number,
  y: number,
  maxDist: number,
): { dist: number; collider: number } | null {
  const ray = new phys.rapier.Ray({ x, y }, { x: 0, y: -1 });
  const hit = phys.world.castRay(ray, maxDist, true, undefined, TERRAIN_QUERY);
  if (!hit) return null;
  return { dist: hit.timeOfImpact, collider: hit.collider.handle as number };
}

/** Terrain ray between two points. Returns fraction 0..1 or null. */
export function terrainRay(
  phys: Phys,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { t: number; nx: number; ny: number } | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1e-6) return null;
  const ray = new phys.rapier.Ray({ x: x0, y: y0 }, { x: dx / len, y: dy / len });
  const hit = phys.world.castRayAndGetNormal(ray, len, true, undefined, TERRAIN_QUERY);
  if (!hit) return null;
  return { t: hit.timeOfImpact / len, nx: hit.normal.x, ny: hit.normal.y };
}

/** Updates scarf tail points (render-only flair, but simulated deterministically). */
export function updateScarf(f: FighterState, tick: number): void {
  let px = f.x - f.faceBlend * 0.12;
  let py = f.y + BODY.headY + 0.04;
  const wave = dsin(tick * 0.35 + f.seat) * 0.12;
  let dx = -(f.vx * 0.09 + f.facing * 1.1);
  let dy = -f.vy * 0.05 - 0.2 + wave;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  dx /= len;
  dy /= len;
  for (let i = 0; i < 3; i++) {
    const tx = px + dx * 0.2;
    const ty = py + dy * 0.2 - i * 0.02;
    const k = i * 2;
    f.scarf[k] = clamp(f.scarf[k]! + (tx - f.scarf[k]!) * 0.55, tx - 0.5, tx + 0.5);
    f.scarf[k + 1] = clamp(f.scarf[k + 1]! + (ty - f.scarf[k + 1]!) * 0.55, ty - 0.5, ty + 0.5);
    px = f.scarf[k]!;
    py = f.scarf[k + 1]!;
  }
}
