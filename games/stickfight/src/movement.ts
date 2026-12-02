import {
  BTN_ATTACK,
  BTN_DASH,
  BTN_GUARD,
  BTN_JUMP,
  BTN_THROW,
  clamp,
  type InputFrame,
} from '@colosseum/sandbox';
import { padUnder, surfaceVelocity, arenaDef } from './arenas';
import {
  canAct,
  tryAttack,
  updateGuard,
  updateThrowAndPickup,
  type Ctx,
} from './combat';
import { BODY, MOVE } from './constants';
import { sense, updateScarf } from './fighter';
import { addEffect, dust } from './fx';
import type { FighterState } from './types';

/** Records rising edges so short taps survive hitstop and buffering windows. */
export function recordInput(f: FighterState, input: InputFrame, tick: number): number {
  const pressed = input.buttons & ~f.prevButtons;
  if (pressed & BTN_JUMP) f.pressJump = tick;
  if (pressed & BTN_ATTACK) f.pressAttack = tick;
  if (pressed & BTN_GUARD) f.pressGuard = tick;
  if (pressed & BTN_DASH) f.pressDash = tick;
  if (pressed & BTN_THROW) f.pressThrow = tick;
  f.heldButtons = input.buttons;
  f.moveX = clamp(input.moveX, -1, 1);
  f.moveY = clamp(input.moveY, -1, 1);
  f.prevButtons = input.buttons;
  return pressed;
}

/** Runs one tick of movement + actions for a live fighter. Returns the standing collider. */
export function driveFighter(ctx: Ctx, f: FighterState, input: InputFrame): number {
  const tick = ctx.tick;
  const state = ctx.state;
  const body = ctx.world.getRigidBody(f.rig.torso);
  if (!body) return -1;
  const pressed = recordInput(f, input, tick);

  const pos = body.translation();
  f.x = pos.x;
  f.y = pos.y;
  f.angle = body.rotation();
  const vel = body.linvel();
  let vx = vel.x;
  let vy = vel.y;

  const wasGrounded = f.grounded;
  const senses = sense(ctx, f, body);
  const surface = senses.grounded ? surfaceVelocity(state, senses.groundCollider) : null;
  const surfVx = surface ? surface.x : 0;
  const surfVy = surface ? surface.y : 0;
  f.grounded = senses.grounded && vy <= surfVy + 0.6;
  f.groundCollider = f.grounded ? senses.groundCollider : -1;
  f.wallDir = f.grounded ? 0 : senses.wallDir;
  if (f.wallDir !== 0) {
    f.wallTick = tick;
    f.lastWallDir = f.wallDir;
  }
  if (f.grounded) {
    f.groundTick = tick;
    f.airJumpsLeft = 1;
    f.airDashUsed = false;
    if (!wasGrounded) {
      f.landTick = tick;
      if (vel.y < -8) dust(state, f.x, f.y - BODY.footY, 0, Math.min(1.6, -vel.y / 12));
    }
  }

  const act = canAct(f, tick);
  const held = f.heldButtons;
  const nearWall =
    f.wallDir !== 0
      ? f.wallDir
      : tick - f.wallTick <= MOVE.wallCoyoteTicks
        ? f.lastWallDir
        : 0;
  updateGuard(ctx, f, (held & BTN_GUARD) !== 0, (pressed & BTN_GUARD) !== 0);
  updateThrowAndPickup(ctx, f, (pressed & BTN_THROW) !== 0);
  tryAttack(ctx, f);

  if (
    act &&
    tick - f.pressDash <= 4 &&
    tick >= f.dashCooldownUntil &&
    (f.grounded || !f.airDashUsed || nearWall !== 0)
  ) {
    let dx = f.moveX;
    let dy = -f.moveY;
    if (!f.grounded && nearWall !== 0 && f.moveX * nearWall >= -0.15 && dy >= -0.25) {
      // Dashing while hugging a wall climbs straight up the wall for recovery.
      dx = -nearWall * 0.2;
      dy = 0.98;
      f.airJumpsLeft = 1;
    } else {
      if (f.grounded && dy < 0) dy = 0;
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 0.3) {
        dx = f.facing;
        dy = 0;
      } else {
        dx /= len;
        dy /= len;
      }
    }
    f.pressDash = -999;
    f.dashStart = tick;
    f.dashUntil = tick + MOVE.dashTicks;
    f.dashCooldownUntil = tick + MOVE.dashCooldown;
    f.invulnUntil = Math.max(f.invulnUntil, tick + MOVE.dashIframes);
    f.dashDirX = dx;
    f.dashDirY = dy;
    f.airDashUsed = !f.grounded;
    f.atk = '';
    f.guarding = false;
    if (Math.abs(dx) > 0.2) f.facing = dx > 0 ? 1 : -1;
    body.setGravityScale(0, true);
    dust(state, f.x, f.y - BODY.footY + 0.1, -dx, 0.9);
  }

  if (tick < f.dashUntil) {
    vx = f.dashDirX * MOVE.dashSpeed;
    vy = f.dashDirY * MOVE.dashSpeed;
    f.trail.push(f.x, f.y);
    if (f.trail.length > 12) f.trail.splice(0, 2);
  } else {
    if (f.dashUntil >= 0 && tick === f.dashUntil) {
      vx *= 0.45;
      vy *= 0.35;
    }
    if (body.gravityScale() !== BODY.gravityScale) {
      body.setGravityScale(BODY.gravityScale, true);
    }
    if (f.trail.length > 0) f.trail.splice(0, 2);

    if (!act) {
      if (f.grounded) vx = surfVx + (vx - surfVx) * 0.86;
      else vx *= 0.995;
      vx += f.moveX * 0.1;
    } else {
      let speed = MOVE.runSpeed;
      if (f.guarding) speed *= MOVE.blockSpeed;
      else if (f.atk !== '' && f.grounded) speed *= 0.35;
      const target = f.moveX * speed;
      if (tick >= f.controlLockUntil) {
        const rel = vx - surfVx;
        const accel = f.grounded
          ? Math.abs(target) > Math.abs(rel) ? MOVE.groundAccel : MOVE.groundDecel
          : MOVE.airAccel;
        vx = surfVx + rel + (target - rel) * accel;
      }
    }

    const buffered = tick - f.pressJump <= MOVE.bufferTicks;
    const coyote = f.grounded || tick - f.groundTick <= MOVE.coyoteTicks;
    if (act && buffered && tick - f.jumpTick > 7) {
      if (coyote) {
        vy = MOVE.jumpVelocity + Math.max(0, surfVy);
        f.jumpTick = tick;
        f.pressJump = -999;
        f.jumpCut = false;
        f.grounded = false;
        f.groundTick = -999;
        dust(state, f.x, f.y - BODY.footY, 0, 0.8);
      } else if (nearWall !== 0) {
        const kickingAway = f.moveX * nearWall < -0.2;
        if (kickingAway) {
          vx = -nearWall * MOVE.wallJumpX;
          vy = MOVE.wallJumpY;
          f.facing = nearWall > 0 ? -1 : 1;
          f.controlLockUntil = tick + MOVE.wallLockTicks;
        } else {
          // Climb straight up the wall so players can recover onto ledges.
          vx = -nearWall * MOVE.wallClimbX;
          vy = MOVE.wallClimbY;
          f.controlLockUntil = tick + MOVE.wallClimbLockTicks;
        }
        f.jumpTick = tick;
        f.pressJump = -999;
        f.wallTick = -999;
        f.jumpCut = false;
        f.airJumpsLeft = 1;
        f.airDashUsed = false;
        dust(state, f.x + nearWall * BODY.radius, f.y, -nearWall, 0.9);
        addEffect(state, {
          kind: 'ring',
          x: f.x + nearWall * BODY.radius,
          y: f.y,
          life: 12,
          color: f.color,
          size: 0.7,
        });
      } else if (f.airJumpsLeft > 0) {
        vy = MOVE.doubleJumpVelocity;
        if (Math.abs(f.moveX) > 0.15) {
          vx = vx * 0.35 + f.moveX * MOVE.runSpeed * 0.85;
          f.facing = f.moveX > 0 ? 1 : -1;
        }
        f.airJumpsLeft -= 1;
        f.jumpTick = tick;
        f.pressJump = -999;
        f.jumpCut = false;
        dust(state, f.x, f.y - BODY.footY, 0, 0.9);
        addEffect(state, {
          kind: 'ring',
          x: f.x,
          y: f.y - BODY.footY,
          life: 12,
          color: f.color,
          size: 0.9,
        });
      }
    }

    if (!f.jumpCut && (held & BTN_JUMP) === 0 && vy > 0) {
      vy *= MOVE.jumpCut;
      f.jumpCut = true;
    }
    if (vy <= 0) f.jumpCut = true;

    if (act && !f.grounded && f.wallDir !== 0 && f.moveX * f.wallDir > -0.1 && vy < -MOVE.wallSlide) {
      vy = -MOVE.wallSlide;
      if (tick % 6 === 0) dust(state, f.x + f.wallDir * BODY.radius, f.y + 0.4, 0, 0.4);
    }
    if (act && !f.grounded && f.moveY > 0.6 && vy < 2) {
      vy = Math.max(vy - 0.9, -MOVE.fastFall);
    } else if (vy < -MOVE.maxFall) {
      vy = -MOVE.maxFall;
    }

    const pad = padUnder(state, f.x, f.y - BODY.footY);
    if (pad >= 0 && vy <= 1) {
      const def = arenaDef(state).pads[pad]!;
      vy = def.power;
      f.jumpCut = true;
      f.airDashUsed = false;
      f.grounded = false;
      addEffect(state, { kind: 'ring', x: f.x, y: def.y + 0.1, life: 14, color: '#d97706', size: 1.3 });
      dust(state, f.x, def.y, 0, 1.2);
    }
  }

  body.setLinvel({ x: vx, y: vy }, true);

  if (act && f.atk === '' && tick >= f.dashUntil) {
    if (f.moveX > 0.2) f.facing = 1;
    else if (f.moveX < -0.2) f.facing = -1;
  }
  f.faceBlend += clamp(f.facing - f.faceBlend, -0.3, 0.3);

  if (tick >= f.stunUntil) f.tumble = false;
  if (!f.tumble) {
    body.setAngvel(clamp(-f.angle * 16, -25, 25), true);
  }

  if (f.grounded) f.runPhase += Math.abs(vx - surfVx) * ctx.dt * 2.4;
  f.vx = vx;
  f.vy = vy;
  updateScarf(f, tick);
  return f.groundCollider;
}
