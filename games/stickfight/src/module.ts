import {
  BTN_START,
  clamp,
  neutralInput,
  type GameModule,
  type HudSummary,
  type InitContext,
  type InputFrame,
  type TickContext,
} from '@colosseum/sandbox';
import {
  ARENAS,
  arenaDef,
  buildArena,
  touchesHazard,
  updateArena,
} from './arenas';
import { botInput, newBot } from './bot';
import {
  killFighter,
  updateAttacks,
  updateItems,
  updateProjectiles,
} from './combat';
import { updateCamera } from './camera';
import { BODY, RULES, WEAPONS } from './constants';
import { createFighter, spawnFighter } from './fighter';
import { addEffect, dust, pruneEffects, shake } from './fx';
import { driveFighter, recordInput } from './movement';
import { renderStickfight } from './render';
import { handleSeatEvents, updateRounds } from './rounds';
import type { FrozenBody, StickState } from './types';

export interface StickfightOptions {
  /** Pin a specific arena index (0..ARENAS.length-1). Omit to rotate. */
  arena?: number;
  /** Whether to rotate arenas between rounds (default true). */
  rotate?: boolean;
  /** Whether to spawn initial and sky-drop weapons (default true). */
  drops?: boolean;
}

function collectDynamicHandles(state: StickState): number[] {
  const handles: number[] = [];
  for (const f of state.fighters) {
    if (!f.active) continue;
    handles.push(f.rig.torso);
    for (const part of f.rig.parts) handles.push(part);
  }
  for (const item of state.items) handles.push(item.body);
  for (const crumble of state.arena.crumbles) {
    if (crumble.stage === 2) handles.push(crumble.body);
  }
  return handles;
}

function freezeBodies(ctx: TickContext<StickState>): void {
  const state = ctx.state;
  if (state.frozen.length === 0) {
    const handles = collectDynamicHandles(state);
    for (const h of handles) {
      const b = ctx.world.getRigidBody(h);
      if (!b || !b.isEnabled()) continue;
      const p = b.translation();
      const v = b.linvel();
      const entry: FrozenBody = {
        h,
        x: p.x,
        y: p.y,
        a: b.rotation(),
        vx: v.x,
        vy: v.y,
        w: b.angvel(),
      };
      state.frozen.push(entry);
    }
  }
  for (const fb of state.frozen) {
    const b = ctx.world.getRigidBody(fb.h);
    if (!b || !b.isEnabled()) continue;
    b.setTranslation({ x: fb.x, y: fb.y }, true);
    b.setRotation(fb.a, true);
    b.setLinvel({ x: 0, y: 0 }, true);
    b.setAngvel(0, true);
  }
}

function thawBodies(ctx: TickContext<StickState>): void {
  const state = ctx.state;
  for (const fb of state.frozen) {
    const b = ctx.world.getRigidBody(fb.h);
    if (!b || !b.isEnabled()) continue;
    b.setTranslation({ x: fb.x, y: fb.y }, true);
    b.setRotation(fb.a, true);
    b.setLinvel({ x: fb.vx, y: fb.vy }, true);
    b.setAngvel(fb.w, true);
  }
  state.frozen = [];
}

function killerCredit(
  f: { lastHitBy: number; lastHitTick: number },
  tick: number,
): number {
  return f.lastHitBy >= 0 && tick - f.lastHitTick <= RULES.killCreditTicks
    ? f.lastHitBy
    : -1;
}

function phaseLabel(state: StickState): string {
  switch (state.phase) {
    case 'empty':
      return 'WAITING';
    case 'practice':
      return 'PRACTICE';
    case 'fight':
      return `ROUND ${state.round}`;
    case 'ko':
      return 'KO!';
    case 'victory':
      return 'VICTORY';
  }
}

export function createStickfight(
  options: StickfightOptions = {},
): GameModule<StickState> {
  const fixedArena =
    options.arena !== undefined
      ? ((options.arena % ARENAS.length) + ARENAS.length) % ARENAS.length
      : -1;
  const rotateArenas = options.rotate ?? true;
  const weaponDrops = options.drops ?? true;

  return {
    name: 'stickfight',

    init(ctx: InitContext): StickState {
      const startIndex = fixedArena >= 0 ? fixedArena : 0;
      const arena = buildArena(ctx, startIndex, ctx.tick);
      const def = ARENAS[startIndex] ?? ARENAS[0]!;
      const [vl, vb, vr, vt] = def.view;

      const state: StickState = {
        phase: 'empty',
        phaseUntil: ctx.tick + RULES.attractRotate,
        round: 0,
        arenaBag: [],
        arena,
        fighters: [],
        items: [],
        projectiles: [],
        effects: [],
        nextId: 1,
        hitstop: 0,
        frozen: [],
        cam: {
          x: (vl + vr) / 2,
          y: (vb + vt) / 2,
          w: vr - vl,
          h: vt - vb,
          shake: 0,
          shakeX: 0,
          shakeY: 0,
        },
        banner: null,
        roundWinner: -1,
        matchWinner: -1,
        nextDropAt: ctx.tick + 180,
        tick: ctx.tick,
        fixedArena,
        rotateArenas,
        weaponDrops,
      };

      const roster = ctx.roster;
      for (let i = 0; i < roster.length; i++) {
        const info = roster[i]!;
        const base = def.spawns[i % def.spawns.length]!;
        const lap = Math.floor(i / def.spawns.length);
        const x = base[0] + (lap % 2 === 0 ? 1 : -1) * 0.5 * lap;
        const y = base[1] + lap * 0.05;
        const f = createFighter(ctx, info.seat, info.kind, info.label, x, y);
        spawnFighter(ctx, f, x, y, ctx.tick);
        state.fighters.push(f);
      }
      state.fighters.sort((a, b) => a.seat - b.seat);

      if (state.fighters.length === 1) {
        state.phase = 'practice';
        state.banner = {
          title: 'PRACTICE',
          subtitle: 'ADD A BOT OR A FRIEND TO START',
          until: ctx.tick + 150,
        };
      } else if (state.fighters.length >= 2) {
        state.phase = 'fight';
        state.round = 1;
        state.phaseUntil = -1;
        state.banner = {
          title: 'ROUND 1',
          subtitle: `${def.name} · FIGHT!`,
          until: ctx.tick + RULES.roundIntro,
        };
      } else {
        state.banner = {
          title: 'STICK FIGHT',
          subtitle: 'SCAN THE QR · ADD A BOT · PRESS + KEYBOARD',
          until: -1,
        };
      }

      updateCamera(state, true);
      return state;
    },

    tick(ctx: TickContext<StickState>): void {
      const state = ctx.state;
      state.tick = ctx.tick;

      handleSeatEvents(ctx, ctx.seatEvents);

      for (const f of state.fighters) {
        if (f.kind === 'bot' && !f.bot) f.bot = newBot(ctx);
      }

      const inputsBySeat = new Map<number, InputFrame>();
      for (const si of ctx.seatInputs) inputsBySeat.set(si.seat, si.frame);

      if (state.hitstop > 0) {
        freezeBodies(ctx);
        for (const f of state.fighters) {
          if (f.kind === 'human' && f.active && f.alive) {
            const input = inputsBySeat.get(f.seat) ?? neutralInput();
            recordInput(f, input, ctx.tick);
          }
        }
        state.hitstop -= 1;
        state.cam.shake *= 0.94;
        if (state.hitstop === 0) thawBodies(ctx);
        return;
      }

      const def = arenaDef(state);
      const standing = new Set<number>();
      let startPressed = false;

      for (const f of state.fighters) {
        if (f.active && f.alive) {
          const input =
            f.kind === 'bot'
              ? botInput(ctx, f)
              : (inputsBySeat.get(f.seat) ?? neutralInput());
          if (
            f.kind === 'human' &&
            ((input.buttons & ~f.prevButtons) & BTN_START) !== 0
          ) {
            startPressed = true;
          }
          const ground = driveFighter(ctx, f, input);
          if (ground >= 0) standing.add(ground);
        } else {
          if (f.kind === 'human') {
            const input = inputsBySeat.get(f.seat) ?? neutralInput();
            if (((input.buttons & ~f.prevButtons) & BTN_START) !== 0) {
              startPressed = true;
            }
            f.prevButtons = input.buttons;
          }
          if (f.active && !f.alive) {
            const body = ctx.world.getRigidBody(f.rig.torso);
            if (body && body.isEnabled()) {
              const p = body.translation();
              f.x = p.x;
              f.y = p.y;
              f.angle = body.rotation();
              if (p.y < def.killY - 8) {
                body.setEnabled(false);
                for (const ph of f.rig.parts) {
                  const pb = ctx.world.getRigidBody(ph);
                  if (pb && pb.isEnabled()) pb.setEnabled(false);
                }
              }
            }
          }
        }
      }

      updateAttacks(ctx);
      updateProjectiles(ctx);
      updateItems(ctx);

      const fell = updateArena(ctx, state, standing);
      for (const idx of fell) {
        const rect = def.crumbles[idx];
        if (!rect) continue;
        const cx = (rect[0] + rect[2]) / 2;
        const cy = (rect[1] + rect[3]) / 2;
        dust(state, cx, cy, 0, 1.4);
        shake(state, 0.2, 0, -1);
      }

      for (const f of state.fighters) {
        if (!f.active || !f.alive) continue;
        if (
          touchesHazard(state, ctx.tick, f.x, f.y, BODY.footY, BODY.headY)
        ) {
          killFighter(ctx, f, killerCredit(f, ctx.tick), -f.vx * 0.3, 6, true);
          continue;
        }
        if (f.y < def.killY || Math.abs(f.x) > def.killX) {
          const sx = clamp(f.x, def.view[0] + 2.2, def.view[2] - 2.2);
          const sy = clamp(f.y, def.view[1] + 1.6, def.view[3] - 1.6);
          addEffect(state, {
            kind: 'text',
            x: sx,
            y: sy,
            life: 44,
            color: f.color,
            text: 'RING OUT!',
            size: 0.9,
          });
          killFighter(
            ctx,
            f,
            killerCredit(f, ctx.tick),
            -Math.sign(f.x) * 4,
            6,
            false,
          );
        }
      }

      updateRounds(ctx, startPressed);
      updateCamera(state, false);
      pruneEffects(state);
    },

    render(rc): void {
      renderStickfight(rc);
    },

    hud(state: StickState): HudSummary {
      return {
        arena: arenaDef(state).name,
        phase: phaseLabel(state),
        scores: state.fighters.map((f) => ({
          seat: f.seat,
          label: f.label,
          score: f.score,
          alive: f.alive && f.active,
          kind: f.kind,
          color: f.color,
          health: f.alive && f.active ? Math.max(0, Math.round(f.health)) : 0,
          maxHealth: RULES.maxHealth,
          weapon: f.alive && f.active && f.weapon !== '' ? WEAPONS[f.weapon].name : '',
        })),
        banner: state.banner
          ? { title: state.banner.title, subtitle: state.banner.subtitle }
          : null,
      };
    },
  };
}
