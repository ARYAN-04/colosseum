import {
  BTN_ATTACK,
  BTN_DASH,
  BTN_GUARD,
  BTN_JUMP,
  BTN_THROW,
  neutralInput,
  type InputFrame,
} from '@colosseum/sandbox';
import { arenaDef, sawPosition } from './arenas';
import { ATTACKS, BODY } from './constants';
import { fighterBySeat, type Ctx } from './combat';
import { groundBelow } from './fighter';
import type { BotState, FighterState } from './types';

export function newBot(ctx: Ctx): BotState {
  return {
    thinkAt: 0,
    targetSeat: -1,
    goalX: 0,
    goalY: 0,
    goalItem: -1,
    moveX: 0,
    jumpHoldUntil: -1,
    guardUntil: -1,
    aggression: 0.45 + ctx.rng.float() * 0.4,
    reaction: ctx.rng.int(7, 13),
    stuckTicks: 0,
    lastX: 0,
    wantAttack: false,
    wantDash: false,
    wantThrow: false,
    aimX: 0,
    aimY: 0,
  };
}

function weaponReach(f: FighterState): number {
  if (f.weapon === 'sword') return ATTACKS.sword.reach;
  if (f.weapon === 'spear') return ATTACKS.spear.reach;
  if (f.weapon === 'hammer') return ATTACKS.hammer.reach;
  if (f.weapon === 'knives' || f.weapon === 'blaster') return 13;
  return 1.05;
}

function safeGroundAt(ctx: Ctx, x: number, y: number, depth: number): boolean {
  const hit = groundBelow(ctx, x, y, depth);
  if (!hit) return false;
  const def = arenaDef(ctx.state);
  const surfaceY = y - hit.dist;
  for (const spike of def.spikes) {
    if (!spike.down && x > spike.l - 0.3 && x < spike.r + 0.3 && Math.abs(surfaceY - spike.y) < 0.6) {
      return false;
    }
  }
  return true;
}

function think(ctx: Ctx, f: FighterState, bot: BotState): void {
  const state = ctx.state;
  const rng = ctx.rng;
  bot.thinkAt = ctx.tick + bot.reaction + rng.int(0, 4);

  let target: FighterState | undefined;
  let bestD = Infinity;
  for (const other of state.fighters) {
    if (other === f || !other.alive || !other.active) continue;
    const d = Math.abs(other.x - f.x) + Math.abs(other.y - f.y) * 1.4;
    if (d < bestD) {
      bestD = d;
      target = other;
    }
  }
  bot.targetSeat = target ? target.seat : -1;

  bot.goalItem = -1;
  if (f.weapon === '') {
    let bestItem = 9;
    for (const item of state.items) {
      if (item.dangerous) continue;
      const d = Math.abs(item.x - f.x) + Math.abs(item.y - f.y);
      if (d < bestItem && (!target || d < bestD * 1.3 + 2)) {
        bestItem = d;
        bot.goalItem = item.id;
        bot.goalX = item.x;
        bot.goalY = item.y;
      }
    }
  }
  if (bot.goalItem < 0) {
    if (target) {
      const ranged = f.weapon === 'knives' || f.weapon === 'blaster';
      const keep = ranged ? 6 : 0.7;
      const side = f.x < target.x ? -1 : 1;
      bot.goalX = target.x + side * keep;
      bot.goalY = target.y;
    } else {
      const def = arenaDef(state);
      bot.goalX = def.spawns[f.seat % def.spawns.length]![0];
      bot.goalY = f.y;
    }
  }

  bot.wantAttack = false;
  bot.wantDash = false;
  bot.wantThrow = false;
  if (target) {
    const dx = target.x - f.x;
    const dy = target.y - f.y;
    const reach = weaponReach(f);
    const ranged = f.weapon === 'knives' || f.weapon === 'blaster';
    bot.aimX = dx;
    bot.aimY = dy;
    if (ranged) {
      if (Math.abs(dy) < 1.2 && Math.abs(dx) < reach) bot.wantAttack = rng.chance(bot.aggression);
    } else if (Math.abs(dx) < reach + 0.2 && Math.abs(dy) < 1.4) {
      bot.wantAttack = rng.chance(0.35 + bot.aggression * 0.6);
    }
    if (f.weapon !== '' && !ranged && Math.abs(dx) > 6 && Math.abs(dy) < 1.5 && rng.chance(0.05)) {
      bot.wantThrow = true;
    }
    if (Math.abs(dx) > 5 && f.grounded && rng.chance(0.06 * bot.aggression)) bot.wantDash = true;

    const threat =
      target.atk !== '' &&
      ctx.tick - target.atkStart < 6 &&
      Math.abs(dx) < weaponReach(target) + 0.6 &&
      Math.abs(dy) < 1.6;
    if (threat && rng.chance(0.38)) {
      bot.guardUntil = ctx.tick + rng.int(4, 12);
      bot.wantAttack = false;
    }
  }
  for (const p of state.projectiles) {
    if (p.owner === f.seat) continue;
    const dx = f.x - p.x;
    if (Math.abs(dx) < 4 && Math.sign(dx) === Math.sign(p.vx) && Math.abs(p.y - f.y) < 1 && rng.chance(0.4)) {
      bot.guardUntil = ctx.tick + 6;
    }
  }
}

/** Deterministic bot controller: returns this tick's synthetic input. */
export function botInput(ctx: Ctx, f: FighterState): InputFrame {
  const bot = f.bot;
  if (!bot || !f.alive || !f.active) return neutralInput(ctx.tick & 0xffff);
  const tick = ctx.tick;
  const state = ctx.state;
  const def = arenaDef(state);
  if (tick >= bot.thinkAt) think(ctx, f, bot);
  if (bot.goalItem >= 0) {
    const item = state.items.find((it) => it.id === bot.goalItem);
    if (item) {
      bot.goalX = item.x;
      bot.goalY = item.y;
    } else bot.goalItem = -1;
  }
  const target = bot.targetSeat >= 0 ? fighterBySeat(state, bot.targetSeat) : undefined;

  let buttons = 0;
  let moveX = 0;
  let moveY = 0;
  const dx = bot.goalX - f.x;
  if (Math.abs(dx) > 0.35) moveX = dx > 0 ? 1 : -1;
  if (target && target.alive && Math.abs(target.x - f.x) < 0.9 && bot.goalItem < 0) moveX = 0;
  let wantJump = false;

  const footY = f.y - BODY.footY;
  const groundNow = safeGroundAt(ctx, f.x, f.y, 30);
  if (!f.grounded && !groundNow) {
    const home = (def.view[0] + def.view[2]) / 2;
    moveX = home > f.x ? 1 : -1;
    if (f.vy < -2 && !f.airDashUsed && tick >= f.dashCooldownUntil) {
      buttons |= BTN_DASH;
      moveY = -0.7;
    }
    if (f.wallDir !== 0) wantJump = true;
  } else if (f.grounded && moveX !== 0) {
    const ahead = f.x + moveX * 0.9;
    if (!safeGroundAt(ctx, ahead, f.y, 4.5)) {
      const far = safeGroundAt(ctx, f.x + moveX * 3.6, f.y + 2.2, 7) || safeGroundAt(ctx, f.x + moveX * 2.4, f.y + 2.4, 6);
      if (far && (bot.goalY > footY - 3 || Math.abs(dx) > 3)) wantJump = true;
      else if (bot.goalY > f.y - 1.2 || !safeGroundAt(ctx, ahead, f.y, 12)) moveX = 0;
    }
  }

  if (f.grounded && bot.goalY > f.y + 1.1 && Math.abs(dx) < 5) wantJump = true;
  if (f.grounded && f.wallDir === 0 && moveX !== 0) {
    if (Math.abs(f.vx) < 0.5) bot.stuckTicks += 1;
    else bot.stuckTicks = 0;
    if (bot.stuckTicks > 20) {
      wantJump = true;
      bot.stuckTicks = 0;
    }
  }
  if (!f.grounded && f.wallDir !== 0 && bot.goalY > f.y && f.vy < 1) {
    moveX = f.wallDir;
    wantJump = tick % 14 === 0;
  }

  const t = tick - state.arena.startTick;
  for (const saw of def.saws) {
    const p = sawPosition(saw, t);
    const sx = p.x - f.x;
    const sy = p.y - f.y;
    if (Math.abs(sx) < saw.r + 2 && Math.abs(sy) < saw.r + 1.5) {
      if (sy < 0.5 && f.grounded) wantJump = true;
      else moveX = sx > 0 ? -1 : 1;
    }
  }

  if (wantJump && tick > bot.jumpHoldUntil && f.grounded && (f.prevButtons & BTN_JUMP) === 0) {
    bot.jumpHoldUntil = tick + 13;
  }
  if (wantJump && !f.grounded && f.wallDir !== 0 && (f.prevButtons & BTN_JUMP) === 0) buttons |= BTN_JUMP;
  if (tick < bot.jumpHoldUntil) buttons |= BTN_JUMP;

  if (tick < bot.guardUntil) {
    buttons |= BTN_GUARD;
    moveX = 0;
  } else if (target && target.alive) {
    if (bot.wantAttack && (f.prevButtons & BTN_ATTACK) === 0) {
      buttons |= BTN_ATTACK;
      const ady = target.y - f.y;
      if (ady > 1.3) moveY = -1;
      else if (ady < -1.3 && !f.grounded) moveY = 1;
      if (f.weapon === 'knives' || f.weapon === 'blaster') {
        moveX = target.x > f.x ? 1 : -1;
        moveY = Math.abs(ady) > 1.5 ? (ady > 0 ? -0.8 : 0.8) : 0;
      } else if (Math.abs(target.x - f.x) > 0.25) {
        moveX = target.x > f.x ? 0.3 : -0.3;
      }
      bot.wantAttack = f.weapon === '' && Math.abs(target.x - f.x) < 1.2 && ctx.rng.chance(0.7);
    }
    if (bot.wantThrow && (f.prevButtons & BTN_THROW) === 0) {
      buttons |= BTN_THROW;
      moveX = target.x > f.x ? 1 : -1;
      moveY = 0;
      bot.wantThrow = false;
    }
    if (bot.wantDash && (f.prevButtons & BTN_DASH) === 0) {
      buttons |= BTN_DASH;
      bot.wantDash = false;
    }
  }
  bot.lastX = f.x;
  return { seq: tick & 0xffff, buttons, moveX, moveY, aimX: moveX, aimY: moveY };
}
