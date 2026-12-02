import {
  clamp,
  datan2,
  dcos,
  dsin,
  type TickContext,
} from '@colosseum/sandbox';
import { arenaDef, segDist2 } from './arenas';
import {
  ATTACKS,
  BLOOD,
  BODY,
  GOLD,
  GUARD,
  INK,
  ITEM_GROUPS,
  RANGED,
  RULES,
  THROW,
  WEAPONS,
  type AttackDef,
} from './constants';
import {
  createRagdoll,
  pushRagdoll,
  terrainRay,
  type Phys,
} from './fighter';
import { addEffect, hitstop, impactWord, shake } from './fx';
import type {
  AttackKind,
  FighterState,
  ItemState,
  StickState,
  WeaponKind,
} from './types';

export type Ctx = TickContext<StickState>;

export function fighterBySeat(state: StickState, seat: number): FighterState | undefined {
  for (const f of state.fighters) if (f.seat === seat) return f;
  return undefined;
}

export const isAttacking = (f: FighterState): boolean => f.atk !== '';

export function attackLength(kind: AttackKind): number {
  if (kind === '' ) return 0;
  if (kind === 'shoot') return 12;
  const def = ATTACKS[kind];
  return def.windup + def.active + def.recovery;
}

export function canAct(f: FighterState, tick: number): boolean {
  return f.alive && tick >= f.stunUntil;
}

/** Aim from the stick, falling back to facing. Returns world-space unit vector. */
export function aimVector(f: FighterState): { x: number; y: number } {
  const ax = f.moveX;
  const ay = -f.moveY;
  const len = Math.sqrt(ax * ax + ay * ay);
  if (len < 0.35) return { x: f.facing, y: 0 };
  return { x: ax / len, y: ay / len };
}

function beginAttack(ctx: Ctx, f: FighterState, kind: AttackKind, dirX: number, dirY: number): void {
  f.atk = kind;
  f.atkStart = ctx.tick;
  f.atkDirX = dirX;
  f.atkDirY = dirY;
  f.atkHits = [];
  f.atkQueued = false;
  f.pressAttack = -999;
  f.guarding = false;
}

/** Starts or chains an attack when the attack button is buffered. */
export function tryAttack(ctx: Ctx, f: FighterState): void {
  const tick = ctx.tick;
  if (!canAct(f, tick) || tick < f.dashUntil) return;
  if (tick - f.pressAttack > 6) return;

  if (f.atk !== '') {
    const elapsed = tick - f.atkStart;
    const isPunch = f.atk === 'jab' || f.atk === 'cross';
    if (!isPunch || f.atk === 'cross' && f.atkCombo >= 2) return;
    const def = ATTACKS[f.atk as 'jab'];
    if (elapsed < def.windup + def.active + 1) return;
  }

  const up = f.moveY < -0.55;
  const down = f.moveY > 0.55;

  if (f.weapon === 'knives' || f.weapon === 'blaster') {
    if (tick < f.fireCooldownUntil) return;
    fireRanged(ctx, f);
    return;
  }

  if (f.weapon === 'sword') {
    f.atkSwing = -f.atkSwing;
    const a = up ? 0.9 : !f.grounded && down ? -0.9 : 0;
    beginAttack(ctx, f, 'sword', dcos(a), dsin(a));
    return;
  }
  if (f.weapon === 'spear') {
    const a = up ? 1.0 : !f.grounded && down ? -1.0 : 0;
    beginAttack(ctx, f, 'spear', dcos(a), dsin(a));
    return;
  }
  if (f.weapon === 'hammer') {
    beginAttack(ctx, f, 'hammer', 1, 0);
    return;
  }

  if (up) {
    beginAttack(ctx, f, 'uppercut', dcos(1.1), dsin(1.1));
    f.atkCombo = 0;
    return;
  }
  if (down && !f.grounded) {
    beginAttack(ctx, f, 'stomp', dcos(-1.2), dsin(-1.2));
    f.atkCombo = 0;
    return;
  }
  const chained = f.atk === 'jab' || f.atk === 'cross';
  const combo = chained ? f.atkCombo + 1 : 0;
  f.atkCombo = combo;
  const kind: AttackKind = combo === 0 ? 'jab' : combo === 1 ? 'cross' : 'kick';
  beginAttack(ctx, f, kind, 1, 0);
}

function fireRanged(ctx: Ctx, f: FighterState): void {
  const state = ctx.state;
  const aim = aimVector(f);
  if (Math.abs(aim.x) > 0.2) f.facing = aim.x > 0 ? 1 : -1;
  const knife = f.weapon === 'knives';
  const spec = knife ? RANGED.knife : RANGED.bullet;
  f.atk = 'shoot';
  f.atkStart = ctx.tick;
  f.atkDirX = aim.x * f.facing;
  f.atkDirY = aim.y;
  f.atkHits = [];
  f.pressAttack = -999;
  f.fireCooldownUntil = ctx.tick + spec.cooldown;
  const ox = f.x + aim.x * 0.75;
  const oy = f.y + BODY.shoulderY - 0.02 + aim.y * 0.75;
  state.nextId += 1;
  state.projectiles.push({
    id: state.nextId,
    kind: knife ? 'knife' : 'bullet',
    owner: f.seat,
    x: ox,
    y: oy,
    vx: aim.x * spec.speed + f.vx * 0.2,
    vy: aim.y * spec.speed + (knife ? 1.2 : 0),
    born: ctx.tick,
  });
  if (!knife) {
    addEffect(state, { kind: 'spark', x: ox, y: oy, life: 7, color: GOLD, angle: datan2(aim.y, aim.x), size: 0.6, extra: 1 });
    shake(state, 0.1, -aim.x, -aim.y);
    const body = ctx.world.getRigidBody(f.rig.torso);
    if (body) {
      const v = body.linvel();
      body.setLinvel({ x: v.x - aim.x * 2.6, y: v.y - aim.y * 1.5 }, true);
    }
  }
  f.ammo -= 1;
  if (f.ammo <= 0) {
    addEffect(state, { kind: 'text', x: f.x, y: f.y + 1.3, life: 40, text: 'EMPTY', color: INK, size: 0.5 });
    f.weapon = '';
    f.ammo = 0;
  }
}

/** Arc test helpers -------------------------------------------------------- */

function attackOrigin(f: FighterState): { x: number; y: number } {
  return { x: f.x + f.facing * 0.05, y: f.y + BODY.shoulderY - 0.05 };
}

function inSector(
  attacker: FighterState,
  def: AttackDef,
  px: number,
  py: number,
  radius: number,
): boolean {
  const o = attackOrigin(attacker);
  const dx = px - o.x;
  const dy = py - o.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (dist - radius > def.reach) return false;
  if (dist < 0.45) return true;
  const base = datan2(attacker.atkDirY, attacker.atkDirX);
  const rel = datan2(dy, dx * attacker.facing) - base;
  const lo = Math.min(def.arcFrom, def.arcTo) - 0.3;
  const hi = Math.max(def.arcFrom, def.arcTo) + 0.3;
  return rel >= lo && rel <= hi;
}

function closestOnFighter(target: FighterState, px: number, py: number): { x: number; y: number } {
  const ax = target.x;
  const ay = target.y - 0.55;
  const by = target.y + 0.6;
  const t = clamp((py - ay) / (by - ay), 0, 1);
  return { x: ax, y: ay + (by - ay) * t };
}

function meleeActive(f: FighterState, tick: number): AttackDef | null {
  if (f.atk === '' || f.atk === 'shoot') return null;
  const def = ATTACKS[f.atk];
  const t = tick - f.atkStart;
  if (t < def.windup || t >= def.windup + def.active) return null;
  return def;
}

const isWeaponAttack = (kind: AttackKind): boolean =>
  kind === 'sword' || kind === 'spear' || kind === 'hammer';

export function updateAttacks(ctx: Ctx): void {
  const state = ctx.state;
  const tick = ctx.tick;
  for (const f of state.fighters) {
    if (f.atk === '') continue;
    if (!f.alive) {
      f.atk = '';
      continue;
    }
    if (tick - f.atkStart >= attackLength(f.atk)) {
      f.atk = '';
      continue;
    }
    const def = meleeActive(f, tick);
    if (!def) continue;
    const kind = f.atk;
    const elapsed = tick - f.atkStart;
    if (elapsed === def.windup) {
      spawnSwingFx(state, f, def);
      if (kind === 'stomp') {
        const body = ctx.world.getRigidBody(f.rig.torso);
        if (body) body.setLinvel({ x: body.linvel().x * 0.6, y: -14 }, true);
      }
      if (kind === 'spear' || kind === 'kick') {
        const body = ctx.world.getRigidBody(f.rig.torso);
        if (body && f.grounded) body.setLinvel({ x: body.linvel().x + f.facing * 4, y: body.linvel().y }, true);
      }
    }

    for (const target of state.fighters) {
      if (target === f || !target.active) continue;
      if (f.atkHits.includes(target.seat)) continue;
      if (!target.alive) {
        if (target.rig.parts.length === 0) continue;
        if (inSector(f, def, target.x, target.y, 0.4)) {
          f.atkHits.push(target.seat);
          pushRagdoll(ctx, target, f.facing * def.knockback * 0.9, def.lift * 0.6 + 4);
          addEffect(state, { kind: 'burst', x: target.x, y: target.y, life: 12, color: INK, size: 0.6, extra: f.facing });
        }
        continue;
      }
      const o = attackOrigin(f);
      const p = closestOnFighter(target, o.x, o.y);
      if (!inSector(f, def, p.x, p.y, BODY.radius)) continue;

      const tdef = meleeActive(target, tick);
      if (tdef && isWeaponAttack(kind) && isWeaponAttack(target.atk) && !target.atkHits.includes(f.seat)) {
        const q = closestOnFighter(f, target.x, target.y);
        if (inSector(target, tdef, q.x, q.y, BODY.radius)) {
          clash(ctx, f, target);
          break;
        }
      }

      f.atkHits.push(target.seat);
      const kbX = f.facing * def.knockback * (kind === 'spear' ? Math.abs(f.atkDirX) : 1);
      const kbY = def.lift + (kind === 'spear' ? f.atkDirY * def.knockback * 0.8 : 0);
      applyHit(ctx, target, f, {
        damage: def.damage,
        kbX,
        kbY,
        hitstop: def.hitstop,
        shake: def.shake,
        disarm: def.disarm,
        guardBreak: def.guardBreak,
        tumble: def.tumble,
        melee: true,
        px: p.x,
        py: p.y,
      });
      if (!f.alive || !isAttacking(f)) break;
    }
  }
}

function spawnSwingFx(state: StickState, f: FighterState, def: AttackDef): void {
  const o = attackOrigin(f);
  const base = datan2(f.atkDirY, f.atkDirX);
  const from = f.atk === 'sword' && f.atkSwing < 0 ? def.arcTo : def.arcFrom;
  const to = f.atk === 'sword' && f.atkSwing < 0 ? def.arcFrom : def.arcTo;
  const weapon = f.atk === 'sword' || f.atk === 'spear' || f.atk === 'hammer';
  if (!weapon) {
    addEffect(state, {
      kind: 'speed',
      x: o.x + f.facing * f.atkDirX * 0.7,
      y: o.y + f.atkDirY * 0.7,
      life: 6,
      color: f.color,
      angle: f.facing > 0 ? base : Math.PI - base,
      size: def.reach * 0.6,
    });
    return;
  }
  const worldFrom = f.facing > 0 ? base + from : Math.PI - base - from;
  const worldTo = f.facing > 0 ? base + to : Math.PI - base - to;
  addEffect(state, {
    kind: 'slash',
    x: o.x,
    y: o.y,
    life: f.atk === 'hammer' ? 12 : 9,
    color: f.color,
    angle: (worldFrom + worldTo) / 2,
    extra: Math.abs(worldTo - worldFrom),
    size: def.reach,
  });
}

function clash(ctx: Ctx, a: FighterState, b: FighterState): void {
  const state = ctx.state;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2 + 0.3;
  for (const f of [a, b]) {
    f.atkHits.push(f === a ? b.seat : a.seat);
    f.atk = '';
    f.stunUntil = ctx.tick + 10;
    const dir = f.x < mx ? -1 : 1;
    const body = ctx.world.getRigidBody(f.rig.torso);
    if (body) body.setLinvel({ x: dir * 9, y: 4 }, true);
  }
  addEffect(state, { kind: 'burst', x: mx, y: my, life: 16, color: GOLD, size: 1.3 });
  addEffect(state, { kind: 'ring', x: mx, y: my, life: 14, color: GOLD, size: 1.4 });
  addEffect(state, { kind: 'text', x: mx, y: my + 1.1, life: 36, color: GOLD, text: 'CLANG!', size: 0.8 });
  hitstop(state, 5);
  shake(state, 0.35);
}

export interface HitSpec {
  damage: number;
  kbX: number;
  kbY: number;
  hitstop: number;
  shake: number;
  disarm: boolean;
  guardBreak: boolean;
  tumble: boolean;
  melee: boolean;
  px: number;
  py: number;
}

export type HitResult = 'miss' | 'hit' | 'block' | 'parry';

export function applyHit(
  ctx: Ctx,
  target: FighterState,
  attacker: FighterState | undefined,
  hit: HitSpec,
): HitResult {
  const state = ctx.state;
  const tick = ctx.tick;
  if (!target.alive || tick < target.invulnUntil) return 'miss';
  const body = ctx.world.getRigidBody(target.rig.torso);
  if (!body) return 'miss';
  const dirX = hit.kbX >= 0 ? 1 : -1;

  if (tick <= target.parryUntil && tick >= target.stunUntil) {
    target.parryUntil = -1;
    target.parryLockUntil = tick;
    target.parryFlashTick = tick;
    target.invulnUntil = tick + 8;
    if (attacker && hit.melee) {
      attacker.atk = '';
      attacker.stunUntil = tick + GUARD.parryStun;
      attacker.tumble = false;
      const ab = ctx.world.getRigidBody(attacker.rig.torso);
      const away = attacker.x < target.x ? -1 : 1;
      if (ab) ab.setLinvel({ x: away * 8.5, y: 5 }, true);
      if (attacker.weapon !== '' && attacker.weapon !== 'knives' && attacker.weapon !== 'blaster') {
        dropWeapon(ctx, attacker, away * 4, 7);
      }
    }
    addEffect(state, { kind: 'burst', x: hit.px, y: hit.py, life: 18, color: GOLD, size: 1.5 });
    addEffect(state, { kind: 'ring', x: target.x, y: target.y + 0.2, life: 16, color: GOLD, size: 1.6 });
    addEffect(state, { kind: 'text', x: target.x, y: target.y + 1.5, life: 40, color: GOLD, text: 'PARRY!', size: 0.9 });
    hitstop(state, 6);
    shake(state, 0.3, -dirX, 0);
    return 'parry';
  }

  const canGuard = target.guarding && tick >= target.stunUntil;
  if (canGuard && !hit.guardBreak) {
    target.health = Math.max(1, target.health - hit.damage * GUARD.blockDamage);
    const v = body.linvel();
    body.setLinvel({ x: v.x + hit.kbX * GUARD.blockKnockback, y: Math.max(v.y, hit.kbY * 0.2) }, true);
    target.stunUntil = tick + 5;
    target.hurtTick = tick;
    addEffect(state, { kind: 'spark', x: hit.px, y: hit.py, life: 10, color: '#9aa4b2', angle: dirX > 0 ? 0 : Math.PI, size: 0.8, extra: 1 });
    hitstop(state, 2);
    shake(state, 0.08, dirX, 0);
    return 'block';
  }
  if (canGuard && hit.guardBreak) {
    target.guarding = false;
    addEffect(state, { kind: 'text', x: target.x, y: target.y + 1.5, life: 40, color: BLOOD, text: 'BREAK!', size: 0.9 });
  }

  const scale = 1 + (1 - target.health / RULES.maxHealth) * 0.85;
  target.health -= hit.damage;
  target.hurtTick = tick;
  target.lastHitBy = attacker ? attacker.seat : target.lastHitBy;
  target.lastHitTick = tick;
  target.atk = '';
  target.guarding = false;
  target.dashUntil = -1;
  const kx = hit.kbX * scale;
  const ky = hit.kbY * scale;
  const strength = Math.sqrt(kx * kx + ky * ky);
  target.stunUntil = tick + Math.round(7 + strength * 1.05);
  target.tumble = hit.tumble || strength > 15;
  target.jumpCut = true;
  const v = body.linvel();
  body.setLinvel({ x: kx + v.x * 0.15, y: ky + Math.max(0, v.y) * 0.2 }, true);
  if (target.tumble) body.setAngvel(-dirX * (5 + strength * 0.4), true);

  addEffect(state, { kind: 'burst', x: hit.px, y: hit.py, life: 14, color: hit.damage >= 20 ? BLOOD : INK, size: 0.6 + hit.damage / 30, extra: dirX });
  addEffect(state, { kind: 'spark', x: hit.px, y: hit.py, life: 10, color: target.color, angle: datan2(ky, kx), size: 0.7 + hit.damage / 40, extra: 0 });
  if (hit.damage >= 12) {
    state.nextId += 1;
    addEffect(state, { kind: 'text', x: hit.px + dirX * 0.4, y: hit.py + 0.9, life: 30, color: INK, text: impactWord(state, state.nextId), size: 0.55 + hit.damage / 60, angle: dirX * 0.15 });
  }
  hitstop(state, hit.hitstop);
  shake(state, hit.shake, dirX, ky > 0 ? 0.3 : -0.3);

  if (hit.disarm && target.weapon !== '') dropWeapon(ctx, target, dirX * 3, 6);

  if (target.health <= 0) {
    killFighter(ctx, target, attacker ? attacker.seat : -1, kx * 0.6, ky * 0.6 + 3, true);
  }
  return 'hit';
}

export function killFighter(
  ctx: Ctx,
  f: FighterState,
  killerSeat: number,
  launchX: number,
  launchY: number,
  dramatic: boolean,
): void {
  if (!f.alive) return;
  const state = ctx.state;
  f.alive = false;
  f.health = 0;
  f.deaths += 1;
  f.deathTick = ctx.tick;
  f.atk = '';
  f.guarding = false;
  f.trail = [];
  if (f.weapon !== '') dropWeapon(ctx, f, launchX * 0.3, 5);
  createRagdoll(ctx, f, launchX, launchY, -Math.sign(launchX || 1) * 9);
  if (state.phase === 'practice') f.respawnAt = ctx.tick + RULES.practiceRespawn;
  const killer = killerSeat >= 0 && killerSeat !== f.seat ? fighterBySeat(state, killerSeat) : undefined;
  if (killer) killer.kills += 1;
  addEffect(state, { kind: 'ink', x: f.x, y: f.y, life: 240, color: f.color, size: 1.3, extra: ctx.tick });
  addEffect(state, { kind: 'burst', x: f.x, y: f.y + 0.2, life: 22, color: BLOOD, size: 2 });
  addEffect(state, { kind: 'ring', x: f.x, y: f.y + 0.2, life: 18, color: INK, size: 2.4 });
  if (dramatic) {
    addEffect(state, { kind: 'text', x: f.x, y: f.y + 1.8, life: 60, color: BLOOD, text: 'K.O.!', size: 1.3 });
    hitstop(state, 8);
    shake(state, 0.75, Math.sign(launchX), 0.4);
  } else {
    shake(state, 0.4);
  }
}

export function updateGuard(ctx: Ctx, f: FighterState, held: boolean, pressed: boolean): void {
  const tick = ctx.tick;
  if (!canAct(f, tick) || f.atk !== '' || tick < f.dashUntil) {
    f.guarding = false;
    return;
  }
  if (pressed && tick >= f.parryLockUntil) {
    f.parryUntil = tick + GUARD.parryWindow;
    f.parryLockUntil = tick + GUARD.parryLock;
    f.guardStart = tick;
  }
  f.guarding = held;
  if (!held) f.guardStart = -1;
}

export function spawnItem(
  phys: Phys,
  state: StickState,
  kind: WeaponKind,
  x: number,
  y: number,
  vx: number,
  vy: number,
  spin: number,
  tick: number,
  ammo = WEAPONS[kind].ammo,
): ItemState {
  const def = WEAPONS[kind];
  const body = phys.world.createRigidBody(
    phys.rapier.RigidBodyDesc.dynamic()
      .setTranslation(x, y)
      .setLinvel(vx, vy)
      .setAngvel(spin)
      .setGravityScale(1.3)
      .setAngularDamping(0.8)
      .setLinearDamping(0.1)
      .setCcdEnabled(true)
      .setCanSleep(false),
  );
  const collider = phys.world.createCollider(
    phys.rapier.ColliderDesc.cuboid(def.length / 2, 0.09)
      .setDensity(def.weight)
      .setFriction(0.9)
      .setRestitution(0.3)
      .setCollisionGroups(ITEM_GROUPS),
    body,
  );
  state.nextId += 1;
  const item: ItemState = {
    id: state.nextId,
    kind,
    ammo,
    body: body.handle as number,
    collider: collider.handle as number,
    thrower: -1,
    thrownTick: -999,
    dangerous: false,
    spawnTick: tick,
    x,
    y,
    angle: 0,
  };
  state.items.push(item);
  return item;
}

export function removeItem(phys: Phys, state: StickState, item: ItemState): void {
  const body = phys.world.getRigidBody(item.body);
  if (body) phys.world.removeRigidBody(body);
  const index = state.items.indexOf(item);
  if (index >= 0) state.items.splice(index, 1);
}

export function dropWeapon(ctx: Ctx, f: FighterState, vx: number, vy: number): void {
  if (f.weapon === '') return;
  const item = spawnItem(ctx, ctx.state, f.weapon, f.x + f.facing * 0.4, f.y + 0.3, f.vx * 0.4 + vx, vy, f.facing * 8, ctx.tick, f.ammo);
  f.pickupLockItem = item.id;
  f.pickupLockUntil = ctx.tick + THROW.pickupLock;
  f.weapon = '';
  f.ammo = 0;
}

function equip(ctx: Ctx, f: FighterState, item: ItemState): void {
  f.weapon = item.kind;
  f.ammo = item.ammo;
  addEffect(ctx.state, { kind: 'text', x: f.x, y: f.y + 1.35, life: 34, color: f.color, text: WEAPONS[item.kind].name, size: 0.45 });
  addEffect(ctx.state, { kind: 'ring', x: item.x, y: item.y, life: 10, color: f.color, size: 0.8 });
  removeItem(ctx, ctx.state, item);
}

function nearestItem(state: StickState, f: FighterState, radius: number, tick: number): ItemState | null {
  let best: ItemState | null = null;
  let bestD = radius * radius;
  for (const item of state.items) {
    if (item.dangerous) continue;
    if (item.id === f.pickupLockItem && tick < f.pickupLockUntil) continue;
    const d = segDist2(item.x, item.y, f.x, f.y - 0.7, f.x, f.y + 0.6);
    if (d < bestD) {
      bestD = d;
      best = item;
    }
  }
  return best;
}

export function updateThrowAndPickup(ctx: Ctx, f: FighterState, pressedThrow: boolean): void {
  const tick = ctx.tick;
  if (!canAct(f, tick)) return;
  const state = ctx.state;
  if (pressedThrow || tick - f.pressThrow <= 3) {
    if (f.weapon !== '') {
      f.pressThrow = -999;
      throwWeapon(ctx, f);
      return;
    }
    const item = nearestItem(state, f, THROW.pickupRadius * 1.5, tick);
    if (item) {
      f.pressThrow = -999;
      equip(ctx, f, item);
      return;
    }
  }
  if (f.weapon === '' && f.atk === '') {
    const item = nearestItem(state, f, THROW.pickupRadius, tick);
    if (item) equip(ctx, f, item);
  }
}

function throwWeapon(ctx: Ctx, f: FighterState): void {
  const aim = aimVector(f);
  const ax = aim.x;
  const ay = Math.abs(aim.y) < 0.2 ? 0.1 : aim.y;
  const len = Math.sqrt(ax * ax + ay * ay);
  const dx = ax / len;
  const dy = ay / len;
  if (Math.abs(dx) > 0.2) f.facing = dx > 0 ? 1 : -1;
  const kind = f.weapon as WeaponKind;
  const item = spawnItem(
    ctx,
    ctx.state,
    kind,
    f.x + dx * 0.7,
    f.y + BODY.shoulderY + dy * 0.6,
    dx * THROW.speed + f.vx * 0.3,
    dy * THROW.speed + 1.5,
    -f.facing * THROW.spin,
    ctx.tick,
    f.ammo,
  );
  item.thrower = f.seat;
  item.thrownTick = ctx.tick;
  item.dangerous = true;
  f.weapon = '';
  f.ammo = 0;
  f.atk = 'shoot';
  f.atkStart = ctx.tick;
  f.atkDirX = dx * f.facing;
  f.atkDirY = dy;
  f.pickupLockItem = item.id;
  f.pickupLockUntil = ctx.tick + THROW.pickupLock;
  addEffect(ctx.state, { kind: 'speed', x: f.x + dx, y: f.y + 0.3 + dy, life: 8, color: f.color, angle: datan2(dy, dx), size: 1.2 });
  shake(ctx.state, 0.12, dx, dy);
}

export function updateItems(ctx: Ctx): void {
  const state = ctx.state;
  const def = arenaDef(state);
  const tick = ctx.tick;
  for (let i = state.items.length - 1; i >= 0; i--) {
    const item = state.items[i]!;
    const body = ctx.world.getRigidBody(item.body);
    if (!body) {
      state.items.splice(i, 1);
      continue;
    }
    const p = body.translation();
    const v = body.linvel();
    item.x = p.x;
    item.y = p.y;
    item.angle = body.rotation();
    if (p.y < def.killY - 4 || Math.abs(p.x) > def.killX + 4) {
      removeItem(ctx, state, item);
      continue;
    }
    if (!item.dangerous) continue;
    const speed = Math.sqrt(v.x * v.x + v.y * v.y);
    if (speed < THROW.minDangerSpeed || tick - item.thrownTick > THROW.dangerTicks) {
      item.dangerous = false;
      continue;
    }
    const wdef = WEAPONS[item.kind];
    for (const target of state.fighters) {
      if (!target.alive || !target.active || target.seat === item.thrower) continue;
      const reach = 0.3 + wdef.length * 0.3;
      if (segDist2(p.x, p.y, target.x, target.y - 0.6, target.x, target.y + 0.6) > reach * reach) continue;
      const dirX = v.x >= 0 ? 1 : -1;
      const thrower = fighterBySeat(state, item.thrower);
      const result = applyHit(ctx, target, thrower, {
        damage: wdef.thrownDamage,
        kbX: dirX * wdef.thrownKnockback,
        kbY: 4 + Math.max(0, v.y * 0.2),
        hitstop: 4,
        shake: 0.3,
        disarm: false,
        guardBreak: item.kind === 'hammer',
        tumble: true,
        melee: false,
        px: p.x,
        py: p.y,
      });
      if (result === 'miss') continue;
      if (result === 'parry') {
        body.setLinvel({ x: -v.x * 1.1, y: Math.abs(v.y) * 0.5 + 3 }, true);
        item.thrower = target.seat;
        item.thrownTick = tick;
      } else {
        body.setLinvel({ x: -v.x * 0.2, y: 4 }, true);
        item.dangerous = false;
      }
      break;
    }
  }
}

export function updateProjectiles(ctx: Ctx): void {
  const state = ctx.state;
  const dt = ctx.dt;
  const tick = ctx.tick;
  for (let i = state.projectiles.length - 1; i >= 0; i--) {
    const p = state.projectiles[i]!;
    const spec = p.kind === 'knife' ? RANGED.knife : RANGED.bullet;
    if (tick - p.born > spec.life) {
      state.projectiles.splice(i, 1);
      continue;
    }
    p.vy -= spec.gravity * dt;
    const nx = p.x + p.vx * dt;
    const ny = p.y + p.vy * dt;
    let removed = false;

    for (const target of state.fighters) {
      if (!target.alive || !target.active || target.seat === p.owner) continue;
      const near =
        segDist2(nx, ny, target.x, target.y - 0.62, target.x, target.y + 0.62) < 0.1 ||
        segDist2((p.x + nx) / 2, (p.y + ny) / 2, target.x, target.y - 0.62, target.x, target.y + 0.62) < 0.1;
      if (!near) continue;
      const owner = fighterBySeat(state, p.owner);
      const dirX = p.vx >= 0 ? 1 : -1;
      const result = applyHit(ctx, target, owner, {
        damage: spec.damage,
        kbX: dirX * spec.knockback,
        kbY: 2.5,
        hitstop: 2,
        shake: 0.12,
        disarm: false,
        guardBreak: false,
        tumble: false,
        melee: false,
        px: nx,
        py: ny,
      });
      if (result === 'miss') continue;
      if (result === 'parry') {
        p.vx = -p.vx * 1.15;
        p.vy = -p.vy;
        p.owner = target.seat;
        p.born = tick;
      } else {
        state.projectiles.splice(i, 1);
        removed = true;
      }
      break;
    }
    if (removed) continue;

    const wall = terrainRay(ctx, p.x, p.y, nx, ny);
    if (wall) {
      const hx = p.x + (nx - p.x) * wall.t;
      const hy = p.y + (ny - p.y) * wall.t;
      if (p.kind === 'knife') {
        addEffect(state, { kind: 'stuck', x: hx, y: hy, life: 150, color: INK, angle: datan2(p.vy, p.vx), size: 1 });
      } else {
        addEffect(state, { kind: 'spark', x: hx, y: hy, life: 8, color: GOLD, angle: datan2(wall.ny, wall.nx), size: 0.5, extra: 1 });
      }
      state.projectiles.splice(i, 1);
      continue;
    }
    p.x = nx;
    p.y = ny;
  }
}
