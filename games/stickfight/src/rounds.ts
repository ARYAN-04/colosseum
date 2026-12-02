import type { SeatEvent } from '@colosseum/sandbox';
import { ARENAS, arenaDef, buildArena, destroyArena } from './arenas';
import { newBot } from './bot';
import {
  dropWeapon,
  fighterBySeat,
  removeItem,
  spawnItem,
  type Ctx,
} from './combat';
import { RULES, WEAPON_KINDS } from './constants';
import {
  createFighter,
  parkFighter,
  removeFighterBodies,
  spawnFighter,
  type Phys,
} from './fighter';
import { addEffect } from './fx';
import type { FighterState, StickState } from './types';

export function activeFighters(state: StickState): FighterState[] {
  return state.fighters.filter((f) => f.active);
}

function spawnPoint(state: StickState, order: number): [number, number] {
  const spawns = arenaDef(state).spawns;
  const base = spawns[order % spawns.length]!;
  const lap = Math.floor(order / spawns.length);
  return [base[0] + (lap % 2 === 0 ? 1 : -1) * 0.5 * lap, base[1] + lap * 0.05];
}

export function chooseArena(ctx: { rng: Ctx['rng'] }, state: StickState): number {
  if (state.fixedArena >= 0) return state.fixedArena % ARENAS.length;
  if (!state.rotateArenas) return state.arena.index;
  if (state.arenaBag.length === 0) {
    const bag: number[] = [];
    for (let i = 0; i < ARENAS.length; i++) if (i !== state.arena.index) bag.push(i);
    for (let i = bag.length - 1; i > 0; i--) {
      const j = ctx.rng.int(0, i);
      const tmp = bag[i]!;
      bag[i] = bag[j]!;
      bag[j] = tmp;
    }
    state.arenaBag = bag;
  }
  return state.arenaBag.shift()!;
}

function clearLoose(phys: Phys, state: StickState): void {
  while (state.items.length > 0) removeItem(phys, state, state.items[0]!);
  state.projectiles = [];
}

export function loadArena(ctx: Ctx, index: number): void {
  const state = ctx.state;
  clearLoose(ctx, state);
  destroyArena(ctx.world, state.arena);
  state.arena = buildArena(ctx, index, ctx.tick);
  state.effects = [];
  state.frozen = [];
  state.hitstop = 0;
}

function seedWeapons(ctx: Ctx, count: number): void {
  if (!ctx.state.weaponDrops) return;
  const def = arenaDef(ctx.state);
  const spots = def.weaponSpawns.slice();
  for (let n = 0; n < count && spots.length > 0; n++) {
    const pick = ctx.rng.int(0, spots.length - 1);
    const [x, y] = spots.splice(pick, 1)[0]!;
    const kind = WEAPON_KINDS[ctx.rng.int(0, WEAPON_KINDS.length - 1)]!;
    spawnItem(ctx, ctx.state, kind, x, y, 0, 0, 0, ctx.tick);
  }
}

export function startRound(ctx: Ctx, newArena: boolean): void {
  const state = ctx.state;
  if (newArena) loadArena(ctx, chooseArena(ctx, state));
  else clearLoose(ctx, state);
  state.phase = 'fight';
  state.round += 1;
  state.roundWinner = -1;
  state.phaseUntil = -1;
  const list = state.fighters;
  const offset = state.round;
  for (let i = 0; i < list.length; i++) {
    const f = list[i]!;
    f.active = true;
    const [x, y] = spawnPoint(state, (i + offset) % Math.max(list.length, 1) + (i >= arenaDef(state).spawns.length ? i : 0));
    spawnFighter(ctx, f, x, y, ctx.tick);
  }
  seedWeapons(ctx, list.length > 3 ? 3 : 2);
  state.nextDropAt = ctx.tick + ctx.rng.int(RULES.dropMin, RULES.dropMax);
  state.banner = {
    title: `ROUND ${state.round}`,
    subtitle: `${arenaDef(state).name} · FIGHT!`,
    until: ctx.tick + RULES.roundIntro,
  };
}

function enterPractice(ctx: Ctx): void {
  const state = ctx.state;
  state.phase = 'practice';
  state.round = 0;
  state.banner = {
    title: 'PRACTICE',
    subtitle: 'ADD A BOT OR A FRIEND TO START',
    until: ctx.tick + 150,
  };
  for (const f of state.fighters) {
    f.active = true;
    if (!f.alive) {
      const [x, y] = spawnPoint(state, 0);
      spawnFighter(ctx, f, x, y, ctx.tick);
    }
  }
  if (state.items.length === 0) seedWeapons(ctx, 2);
  state.nextDropAt = ctx.tick + 240;
}

function enterEmpty(ctx: Ctx): void {
  const state = ctx.state;
  state.phase = 'empty';
  state.round = 0;
  state.phaseUntil = ctx.tick + RULES.attractRotate;
  state.banner = null;
  for (const f of state.fighters) f.score = 0;
}

/** Re-evaluates the phase after the roster changed. */
function rosterChanged(ctx: Ctx): void {
  const state = ctx.state;
  const n = state.fighters.length;
  if (n === 0) {
    if (state.phase !== 'empty') enterEmpty(ctx);
    return;
  }
  if (n === 1) {
    if (state.phase !== 'practice') enterPractice(ctx);
    return;
  }
  if (state.phase === 'empty' || state.phase === 'practice') {
    for (const f of state.fighters) f.score = 0;
    startRound(ctx, true);
  } else if (state.phase === 'fight') {
    checkRoundEnd(ctx);
  }
}

export function handleSeatEvents(ctx: Ctx, events: readonly SeatEvent[]): void {
  if (events.length === 0) return;
  const state = ctx.state;
  for (const event of events) {
    const existing = fighterBySeat(state, event.seat);
    if (event.type === 'leave') {
      if (!existing) continue;
      if (existing.alive && existing.weapon !== '') dropWeapon(ctx, existing, 0, 4);
      removeFighterBodies(ctx, existing);
      state.fighters.splice(state.fighters.indexOf(existing), 1);
      addEffect(state, { kind: 'ring', x: existing.x, y: existing.y, life: 20, color: existing.color, size: 1.5 });
      continue;
    }
    if (existing) continue;
    const order = state.fighters.length;
    const [x, y] = spawnPoint(state, order);
    const f = createFighter(ctx, event.seat, event.kind, event.label, x, y);
    if (event.kind === 'bot') f.bot = newBot(ctx);
    state.fighters.push(f);
    state.fighters.sort((a, b) => a.seat - b.seat);
    if (state.phase === 'fight' || state.phase === 'ko' || state.phase === 'victory') {
      parkFighter(ctx, f);
      addEffect(state, { kind: 'text', x: state.cam.x, y: state.cam.y + state.cam.h * 0.3, life: 60, color: f.color, text: `${f.label} JOINS NEXT ROUND`, size: 0.5 });
    } else {
      spawnFighter(ctx, f, x, y, ctx.tick);
      addEffect(state, { kind: 'ring', x, y: y + 0.8, life: 20, color: f.color, size: 1.8 });
    }
  }
  rosterChanged(ctx);
}

export function checkRoundEnd(ctx: Ctx): void {
  const state = ctx.state;
  if (state.phase !== 'fight') return;
  const participants = activeFighters(state);
  if (participants.length < 2) {
    if (state.fighters.length >= 2) startRound(ctx, false);
    return;
  }
  const alive = participants.filter((f) => f.alive);
  if (alive.length > 1) return;
  const winner = alive[0];
  state.roundWinner = winner ? winner.seat : -1;
  if (winner) {
    winner.score += 1;
    if (winner.score >= RULES.winsToMatch) {
      state.phase = 'victory';
      state.matchWinner = winner.seat;
      state.phaseUntil = ctx.tick + RULES.victoryHold;
      state.banner = {
        title: `${winner.label} WINS!`,
        subtitle: `FIRST TO ${RULES.winsToMatch} · START FOR REMATCH`,
        until: state.phaseUntil,
      };
      addEffect(state, { kind: 'burst', x: winner.x, y: winner.y + 1, life: 40, color: winner.color, size: 3 });
      return;
    }
  }
  state.phase = 'ko';
  state.phaseUntil = ctx.tick + RULES.koHold;
  state.banner = {
    title: winner ? `${winner.label} TAKES IT` : 'DRAW',
    subtitle: winner ? `${winner.score} / ${RULES.winsToMatch} ROUNDS` : 'NOBODY SURVIVED',
    until: state.phaseUntil,
  };
}

/** Phase timers, practice respawns, attract rotation and sky drops. */
export function updateRounds(ctx: Ctx, startPressed: boolean): void {
  const state = ctx.state;
  const tick = ctx.tick;
  if (state.banner && state.banner.until >= 0 && tick >= state.banner.until && state.phase !== 'empty') {
    state.banner = null;
  }
  switch (state.phase) {
    case 'empty':
      state.banner = { title: 'STICK FIGHT', subtitle: 'SCAN THE QR · ADD A BOT · PRESS + KEYBOARD', until: -1 };
      if (tick >= state.phaseUntil && state.rotateArenas && state.fixedArena < 0) {
        loadArena(ctx, (state.arena.index + 1) % ARENAS.length);
        state.phaseUntil = tick + RULES.attractRotate;
      }
      return;
    case 'practice':
      for (const f of state.fighters) {
        if (!f.alive && f.respawnAt >= 0 && tick >= f.respawnAt) {
          const [x, y] = spawnPoint(state, ctx.rng.int(0, arenaDef(state).spawns.length - 1));
          spawnFighter(ctx, f, x, y, tick);
          addEffect(state, { kind: 'ring', x, y: y + 0.8, life: 20, color: f.color, size: 1.8 });
        }
      }
      break;
    case 'fight':
      checkRoundEnd(ctx);
      break;
    case 'ko':
      if (tick >= state.phaseUntil || startPressed) startRound(ctx, true);
      return;
    case 'victory':
      if (tick >= state.phaseUntil || startPressed) {
        for (const f of state.fighters) f.score = 0;
        state.round = 0;
        state.matchWinner = -1;
        startRound(ctx, true);
      }
      return;
  }
  skyDrops(ctx);
}

function skyDrops(ctx: Ctx): void {
  const state = ctx.state;
  if (!state.weaponDrops || ctx.tick < state.nextDropAt) return;
  state.nextDropAt = ctx.tick + ctx.rng.int(RULES.dropMin, RULES.dropMax);
  if (state.items.length >= RULES.maxItems) return;
  const def = arenaDef(state);
  let x = def.drop[0] + ctx.rng.float() * (def.drop[1] - def.drop[0]);
  for (let attempt = 0; attempt < 4; attempt++) {
    const crowded = state.items.some((it) => Math.abs(it.x - x) < 2.5);
    if (!crowded) break;
    x = def.drop[0] + ctx.rng.float() * (def.drop[1] - def.drop[0]);
  }
  const kind = WEAPON_KINDS[ctx.rng.int(0, WEAPON_KINDS.length - 1)]!;
  spawnItem(ctx, state, kind, x, def.dropY, 0, -3, ctx.rng.float() * 4 - 2, ctx.tick);
  addEffect(state, { kind: 'drop', x, y: def.dropY, life: 50, color: def.accent });
}
