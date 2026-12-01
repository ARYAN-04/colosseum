import type {
  GameModule,
  HudSummary,
  InitContext,
  InputFrame,
  RenderContext,
  TickContext,
} from '@colosseum/sandbox';
import {
  BTN_ATTACK,
  BTN_GUARD,
  BTN_JUMP,
  clamp,
  dcos,
  dsin,
  hasButton,
  neutralInput,
  normalize,
} from '@colosseum/sandbox';
import type { UnitImpulseJoint } from '@dimforge/rapier2d-deterministic-compat';
import {
  ARENA,
  BODY,
  COMBAT,
  MOTOR,
  MOVE,
  SPAWN,
  spawnXOf,
} from './constants';
import {
  createArena,
  createFighter,
  removeFighter,
  resetFighter,
  setFighterEnabled,
} from './rig';
import { renderStickfight, seatPalette } from './render';
import type { FighterState, StickState } from './types';

function fighterBySeat(
  state: StickState,
  seat: number,
): FighterState | undefined {
  return state.fighters.find((f) => f.seat === seat);
}

function isGrounded(
  ctx: TickContext<StickState>,
  fighter: FighterState,
): boolean {
  const body = ctx.world.getRigidBody(fighter.rig.torso);
  if (!body) return false;
  const position = body.translation();
  for (const offset of [-0.22, 0.22]) {
    const ray = new ctx.rapier.Ray(
      { x: position.x + offset, y: position.y - 0.35 },
      { x: 0, y: -1 },
    );
    const hit = ctx.world.castRayAndGetNormal(
      ray,
      0.85,
      true,
      undefined,
      undefined,
      undefined,
      body,
    );
    if (hit && hit.normal.y > 0.5) return true;
  }
  return false;
}

function bodyBelongsTo(fighter: FighterState, bodyHandle: number): boolean {
  const rig = fighter.rig;
  return (
    bodyHandle === rig.torso ||
    bodyHandle === rig.head ||
    bodyHandle === rig.upperBack ||
    bodyHandle === rig.foreBack ||
    bodyHandle === rig.upperFront ||
    bodyHandle === rig.foreFront
  );
}

function addEffect(
  state: StickState,
  x: number,
  y: number,
  tick: number,
  kind: 'hit' | 'ko' | 'respawn',
  seat: number,
): void {
  state.effects.push({ x, y, tick, kind, seat });
}

function killFighter(
  ctx: TickContext<StickState>,
  fighter: FighterState,
  killerSeat: number,
): void {
  if (!fighter.alive) return;
  const body = ctx.world.getRigidBody(fighter.rig.torso);
  const position = body?.translation() ?? { x: 0, y: 0 };
  fighter.alive = false;
  fighter.health = 0;
  fighter.deaths += 1;
  fighter.respawnAt = ctx.tick + COMBAT.respawnTicks;
  setFighterEnabled(ctx.world, fighter, false);
  addEffect(ctx.state, position.x, position.y, ctx.tick, 'ko', killerSeat);

  if (killerSeat >= 0 && killerSeat !== fighter.seat) {
    const killer = fighterBySeat(ctx.state, killerSeat);
    if (killer) {
      killer.kills += 1;
      if (killer.kills >= COMBAT.killsToWin && ctx.state.winner < 0) {
        ctx.state.winner = killerSeat;
        ctx.state.matchResetAt = ctx.tick + COMBAT.matchResetTicks;
      }
    }
  }
}

function applyHit(
  ctx: TickContext<StickState>,
  attacker: FighterState,
  target: FighterState,
  otherColliderHandle: number,
): void {
  const otherCollider = ctx.world.getCollider(otherColliderHandle);
  if (!otherCollider) return;
  const parent = otherCollider.parent();
  if (!parent) return;
  if (!bodyBelongsTo(target, parent.handle as number)) return;

  const sword = ctx.world.getRigidBody(attacker.rig.sword);
  if (!sword) return;
  const angle = sword.rotation();
  const angular = sword.angvel();
  const velocity = sword.linvel();
  const tipRadius = attacker.side * BODY.swordHalfHeight;
  const rx = -dsin(angle) * tipRadius;
  const ry = dcos(angle) * tipRadius;
  const tipVx = velocity.x - angular * ry;
  const tipVy = velocity.y + angular * rx;
  const speed = Math.min(40, Math.sqrt(tipVx * tipVx + tipVy * tipVy));

  const headshot = (parent.handle as number) === target.rig.head;
  const guarding = target.guard;
  let damage = Math.min(34, 13 + speed * 1.45);
  if (headshot) damage *= 1.35;
  if (guarding) damage *= 0.35;

  target.health -= damage;
  target.stunUntil = ctx.tick + (guarding ? 6 : COMBAT.hitStunTicks);
  target.hitBySwing = attacker.lastSwingId;

  const attackerBody = ctx.world.getRigidBody(attacker.rig.torso);
  const targetBody = ctx.world.getRigidBody(target.rig.torso);
  if (attackerBody && targetBody) {
    const from = attackerBody.translation();
    const to = targetBody.translation();
    const direction = normalize(
      to.x - from.x,
      to.y - from.y,
      attacker.side,
      0,
    );
    const impulse = (1.8 + damage * 0.07) * (guarding ? 0.45 : 1);
    targetBody.applyImpulse(
      { x: direction.x * impulse, y: direction.y * impulse + 1.1 },
      true,
    );
    addEffect(ctx.state, to.x, to.y + 0.2, ctx.tick, 'hit', attacker.seat);
  }

  if (target.health <= 0) killFighter(ctx, target, attacker.seat);
}

function bodyHandles(fighter: FighterState): number[] {
  const rig = fighter.rig;
  return [
    rig.torso,
    rig.head,
    rig.upperBack,
    rig.foreBack,
    rig.upperFront,
    rig.foreFront,
  ];
}

/**
 * Stationary overlaps do not emit "started" events, so an active swing also
 * checks intersections directly. This keeps point-blank hits reliable.
 */
function swordOverlap(
  ctx: TickContext<StickState>,
  attacker: FighterState,
  target: FighterState,
): number | null {
  const sword = ctx.world.getCollider(attacker.swordCollider);
  if (!sword) return null;
  for (const handle of bodyHandles(target)) {
    const body = ctx.world.getRigidBody(handle);
    if (!body) continue;
    for (let i = 0; i < body.numColliders(); i++) {
      const collider = body.collider(i);
      if (ctx.world.intersectionPair(sword, collider)) {
        return collider.handle as number;
      }
    }
  }
  return null;
}

function handleCollisions(ctx: TickContext<StickState>): void {
  for (const event of ctx.events) {
    if (!event.started) continue;
    for (const attacker of ctx.state.fighters) {
      if (!attacker.alive) continue;
      if (ctx.tick > attacker.attackUntil) continue;
      if (attacker.lastSwingId < 0) continue;
      if (
        event.a !== attacker.swordCollider &&
        event.b !== attacker.swordCollider
      ) {
        continue;
      }
      const other =
        event.a === attacker.swordCollider ? event.b : event.a;
      for (const target of ctx.state.fighters) {
        if (target.seat === attacker.seat || !target.alive) continue;
        if (target.hitBySwing === attacker.lastSwingId) continue;
        applyHit(ctx, attacker, target, other);
      }
    }
  }

  for (const attacker of ctx.state.fighters) {
    if (!attacker.alive) continue;
    if (ctx.tick > attacker.attackUntil) continue;
    if (attacker.lastSwingId < 0) continue;
    for (const target of ctx.state.fighters) {
      if (target.seat === attacker.seat || !target.alive) continue;
      if (target.hitBySwing === attacker.lastSwingId) continue;
      const hit = swordOverlap(ctx, attacker, target);
      if (hit !== null) applyHit(ctx, attacker, target, hit);
    }
  }
}

function updateMotors(
  ctx: TickContext<StickState>,
  fighter: FighterState,
): void {
  const attacking =
    ctx.tick >= fighter.attackStart && ctx.tick < fighter.attackUntil;
  const shoulder = ctx.world.getImpulseJoint(
    fighter.joints.shoulderFront,
  ) as UnitImpulseJoint | null;
  const elbow = ctx.world.getImpulseJoint(
    fighter.joints.elbowFront,
  ) as UnitImpulseJoint | null;
  const wrist = ctx.world.getImpulseJoint(
    fighter.joints.wrist,
  ) as UnitImpulseJoint | null;
  if (!shoulder || !elbow || !wrist) return;

  if (attacking) {
    wrist.configureMotorVelocity(
      -fighter.side * COMBAT.swingVelocity,
      COMBAT.swingTorqueFactor,
    );
    return;
  }

  shoulder.configureMotorPosition(
    MOTOR.shoulder.pose,
    MOTOR.shoulder.stiffness,
    MOTOR.shoulder.damping,
  );
  elbow.configureMotorPosition(
    MOTOR.elbow.pose,
    MOTOR.elbow.stiffness,
    MOTOR.elbow.damping,
  );
  wrist.configureMotorPosition(
    -fighter.side * MOTOR.wrist.pose,
    MOTOR.wrist.stiffness,
    MOTOR.wrist.damping,
  );
}

function driveFighter(
  ctx: TickContext<StickState>,
  fighter: FighterState,
  input: InputFrame,
): void {
  const body = ctx.world.getRigidBody(fighter.rig.torso);
  if (!body) return;

  const pressed = input.buttons & ~fighter.prevButtons;
  fighter.prevButtons = input.buttons;
  fighter.guard = hasButton(input, BTN_GUARD);
  fighter.grounded = isGrounded(ctx, fighter);

  const stunned = ctx.tick < fighter.stunUntil;
  const frozen = ctx.state.winner >= 0;
  const velocity = body.linvel();
  let vx = velocity.x;
  let vy = velocity.y;

  if (!stunned && !frozen) {
    const target = clamp(input.moveX, -1, 1) * MOVE.speed;
    const control = fighter.grounded ? MOVE.groundControl : MOVE.airControl;
    vx += (target - vx) * control;
    if (fighter.grounded && (pressed & BTN_JUMP) !== 0) {
      vy = MOVE.jumpVelocity;
      fighter.grounded = false;
    }
  }
  body.setLinvel({ x: vx, y: vy }, true);

  const angle = body.rotation();
  const torque = clamp(
    -MOVE.uprightStiffness * dsin(angle) - MOVE.uprightDamping * body.angvel(),
    -MOVE.maxUprightTorque,
    MOVE.maxUprightTorque,
  );
  body.addTorque(torque, true);

  if (
    !stunned &&
    !frozen &&
    (pressed & BTN_ATTACK) !== 0 &&
    ctx.tick >= fighter.cooldownUntil
  ) {
    fighter.lastSwingId = ctx.state.nextSwingId;
    ctx.state.nextSwingId += 1;
    fighter.attackStart = ctx.tick;
    fighter.attackUntil = ctx.tick + COMBAT.attackTicks;
    fighter.cooldownUntil = ctx.tick + COMBAT.attackCooldownTicks;
  }

  updateMotors(ctx, fighter);
}

function botInput(
  ctx: TickContext<StickState>,
  fighter: FighterState,
): InputFrame {
  const selfBody = ctx.world.getRigidBody(fighter.rig.torso);
  if (!selfBody) return neutralInput();
  const selfPos = selfBody.translation();

  let nearestDist = 9999;
  let targetDx = 0;
  for (const other of ctx.state.fighters) {
    if (other.seat === fighter.seat || !other.alive) continue;
    const body = ctx.world.getRigidBody(other.rig.torso);
    if (!body) continue;
    const dx = body.translation().x - selfPos.x;
    const dist = Math.abs(dx);
    if (dist < nearestDist) {
      nearestDist = dist;
      targetDx = dx;
    }
  }
  if (nearestDist > 500) return neutralInput();

  let moveX = 0;
  if (nearestDist > 1.35) moveX = targetDx > 0 ? 0.75 : -0.75;
  else if (nearestDist < 0.7) moveX = targetDx > 0 ? -0.45 : 0.45;

  let buttons = 0;
  if (nearestDist < 1.9 && ctx.tick >= fighter.cooldownUntil && ctx.rng.chance(0.14)) {
    buttons |= BTN_ATTACK;
  }
  if (fighter.grounded && ctx.rng.chance(0.012)) {
    buttons |= BTN_JUMP;
  }
  if (nearestDist < 2.2 && ctx.rng.chance(0.1)) {
    buttons |= BTN_GUARD;
  }
  return { seq: ctx.tick & 0xffff, buttons, moveX, moveY: 0, aimX: 0, aimY: 0 };
}

function handleSeatEvents(ctx: TickContext<StickState>): void {
  for (const event of ctx.seatEvents) {
    if (event.type === 'leave') {
      const idx = ctx.state.fighters.findIndex((f) => f.seat === event.seat);
      if (idx >= 0) {
        removeFighter(ctx.world, ctx.state.fighters[idx]!);
        ctx.state.fighters.splice(idx, 1);
      }
    } else {
      const existing = fighterBySeat(ctx.state, event.seat);
      if (!existing) {
        ctx.state.fighters.push(
          createFighter(
            ctx,
            event.seat,
            ctx.state.spawnX,
            event.kind,
            event.label,
          ),
        );
        ctx.state.fighters.sort((a, b) => a.seat - b.seat);
      } else {
        existing.kind = event.kind;
        existing.label = event.label;
      }
    }
  }
}

function updateFighters(ctx: TickContext<StickState>): void {
  const bySeat = new Map<number, InputFrame>();
  for (const entry of ctx.seatInputs) {
    bySeat.set(entry.seat, entry.frame);
  }
  for (const fighter of ctx.state.fighters) {
    if (!fighter.alive) continue;
    const input =
      fighter.kind === 'bot'
        ? botInput(ctx, fighter)
        : (bySeat.get(fighter.seat) ?? neutralInput());
    driveFighter(ctx, fighter, input);
  }
}

function checkFalls(ctx: TickContext<StickState>): void {
  for (const fighter of ctx.state.fighters) {
    if (!fighter.alive) continue;
    const body = ctx.world.getRigidBody(fighter.rig.torso);
    if (!body) continue;
    if (body.translation().y < ARENA.killY) killFighter(ctx, fighter, -1);
  }
}

function updateRespawns(ctx: TickContext<StickState>): void {
  if (ctx.state.winner >= 0) return;
  for (const fighter of ctx.state.fighters) {
    if (fighter.alive) continue;
    if (ctx.tick < fighter.respawnAt) continue;
    resetFighter(ctx.world, fighter, ctx.state.spawnX);
    addEffect(
      ctx.state,
      spawnXOf(fighter.seat, ctx.state.spawnX),
      1,
      ctx.tick,
      'respawn',
      fighter.seat,
    );
  }
}

function resetMatch(ctx: TickContext<StickState>): void {
  for (const fighter of ctx.state.fighters) {
    fighter.kills = 0;
    fighter.deaths = 0;
    resetFighter(ctx.world, fighter, ctx.state.spawnX);
  }
  ctx.state.winner = -1;
  ctx.state.matchResetAt = -1;
  ctx.state.effects = [];
}

function tick(state: StickState, ctx: TickContext<StickState>): void {
  handleSeatEvents(ctx);
  handleCollisions(ctx);
  updateFighters(ctx);
  checkFalls(ctx);

  if (
    state.winner >= 0 &&
    state.matchResetAt >= 0 &&
    ctx.tick >= state.matchResetAt
  ) {
    resetMatch(ctx);
  } else {
    updateRespawns(ctx);
  }

  const living = state.effects.filter((effect) => ctx.tick - effect.tick < 28);
  state.effects = living.slice(-32);
}

export interface StickfightOptions {
  /** Half-distance between the two spawn points, in metres. */
  spawnX?: number;
}

export function createStickfight(
  options: StickfightOptions = {},
): GameModule<StickState> {
  const spawnX = options.spawnX ?? SPAWN.x;
  return {
    name: 'stickfight',
    init(ctx: InitContext): StickState {
      createArena(ctx);
      const fighters: FighterState[] = [];
      for (const entry of ctx.roster) {
        fighters.push(
          createFighter(ctx, entry.seat, spawnX, entry.kind, entry.label),
        );
      }
      return {
        spawnX,
        winner: -1,
        matchResetAt: -1,
        nextSwingId: 0,
        fighters,
        effects: [],
      };
    },
    tick(ctx: TickContext<StickState>): void {
      tick(ctx.state, ctx);
    },
    render(ctx: RenderContext<StickState>): void {
      renderStickfight(ctx);
    },
    hud(state: StickState): HudSummary {
      const winner =
        state.winner >= 0 ? fighterBySeat(state, state.winner) : undefined;
      return {
        arena: 'ARENA',
        phase: state.winner >= 0 ? 'VICTORY' : 'BRAWL',
        scores: state.fighters.map((fighter) => ({
          seat: fighter.seat,
          label: fighter.label,
          score: fighter.kills,
          alive: fighter.alive,
          kind: fighter.kind,
          color: seatPalette(fighter.seat).stroke,
        })),
        banner: winner
          ? {
              title: `${winner.label} WINS`,
              subtitle: 'next round starting soon',
            }
          : null,
      };
    },
  };
}
