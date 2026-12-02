import { dcos, TAU, type RapierApi } from '@colosseum/sandbox';
import type { World } from '@dimforge/rapier2d-deterministic-compat';
import { WORLD_GROUPS } from './constants';
import type { ArenaRuntime, CrumbleState, MoverState, StickState } from './types';

/** Axis-aligned rectangle: left, bottom, right, top (world units, y up). */
export type Rect = readonly [number, number, number, number];

export interface MoverDef {
  rect: Rect;
  dx: number;
  dy: number;
  period: number;
  phase: number;
}

export interface SawDef {
  x: number;
  y: number;
  r: number;
  dx: number;
  dy: number;
  period: number;
  phase: number;
}

export interface SpikeDef {
  l: number;
  r: number;
  y: number;
  down: boolean;
}

export interface PadDef {
  l: number;
  r: number;
  y: number;
  power: number;
}

export type Theme =
  | 'dojo'
  | 'peaks'
  | 'towers'
  | 'spikes'
  | 'hall'
  | 'mill'
  | 'keep'
  | 'sky';

export interface ArenaDef {
  name: string;
  theme: Theme;
  accent: string;
  blocks: Rect[];
  movers: MoverDef[];
  crumbles: Rect[];
  spikes: SpikeDef[];
  saws: SawDef[];
  pads: PadDef[];
  spawns: [number, number][];
  weaponSpawns: [number, number][];
  drop: [number, number];
  dropY: number;
  view: Rect;
  killY: number;
  killX: number;
}

export const ARENAS: readonly ArenaDef[] = [
  {
    name: 'DOJO STEPS',
    theme: 'dojo',
    accent: '#e63946',
    blocks: [
      [-10.5, -8, 10.5, 0],
      [-8.8, 2.9, -4.4, 3.3],
      [4.4, 2.9, 8.8, 3.3],
      [-2.6, 5.6, 2.6, 6.0],
      [-14.2, -5.5, -11.8, -0.6],
      [11.8, -5.5, 14.2, -0.6],
      [-13.6, 2.4, -10.8, 2.75],
      [10.8, 2.4, 13.6, 2.75],
    ],
    movers: [],
    crumbles: [],
    spikes: [],
    saws: [],
    pads: [],
    spawns: [
      [-3.2, 0], [3.2, 0], [-6.6, 3.3], [6.6, 3.3], [-8.8, 0], [8.8, 0],
      [0, 6.0], [-1.5, 0], [1.5, 0], [-13.0, -0.6], [13.0, -0.6], [-12.2, 2.75], [12.2, 2.75],
    ],
    weaponSpawns: [[0, 6.5], [-6.6, 3.8], [6.6, 3.8]],
    drop: [-10, 10],
    dropY: 14,
    view: [-16, -6, 16, 11.5],
    killY: -12,
    killX: 21,
  },
  {
    name: 'GREAT BRIDGE',
    theme: 'peaks',
    accent: '#1d4ed8',
    blocks: [
      [-12.0, -1.6, 12.0, 0],
      [-14.6, -8, -11.4, 2.0],
      [11.4, -8, 14.6, 2.0],
      [-8.6, 3.2, -4.0, 3.6],
      [4.0, 3.2, 8.6, 3.6],
      [-2.4, 5.6, 2.4, 6.0],
    ],
    movers: [],
    crumbles: [
      [-4.0, 3.2, -2.0, 3.6],
      [2.0, 3.2, 4.0, 3.6],
    ],
    spikes: [],
    saws: [],
    pads: [],
    spawns: [
      [-3.2, 0], [3.2, 0], [-13.0, 2.0], [13.0, 2.0], [-6.3, 3.6], [6.3, 3.6],
      [0, 6.0], [-9.2, 0], [9.2, 0], [-1.5, 0], [1.5, 0],
    ],
    weaponSpawns: [[0, 6.5], [-13.0, 2.5], [13.0, 2.5]],
    drop: [-12, 12],
    dropY: 14,
    view: [-16.5, -6, 16.5, 11],
    killY: -12,
    killX: 21,
  },
  {
    name: 'TWIN TOWERS',
    theme: 'towers',
    accent: '#7c3aed',
    blocks: [
      [-12.5, -8, 12.5, -1.5],
      [-9.4, -1.5, -5.8, 3.8],
      [5.8, -1.5, 9.4, 3.8],
      [-14.2, 1.4, -9.4, 1.8],
      [9.4, 1.4, 14.2, 1.8],
      [-2.6, 6.8, 2.6, 7.2],
    ],
    movers: [{ rect: [-2.1, -0.8, 2.1, -0.4], dx: 0, dy: 5.0, period: 300, phase: 0 }],
    crumbles: [],
    spikes: [],
    saws: [],
    pads: [],
    spawns: [
      [-7.6, 3.8], [7.6, 3.8], [-3.8, -1.5], [3.8, -1.5], [-11.8, 1.8], [11.8, 1.8],
      [0, 7.2], [-10.8, -1.5], [10.8, -1.5], [-6.8, 3.8], [6.8, 3.8],
    ],
    weaponSpawns: [[0, 7.7], [-7.6, 4.3], [7.6, 4.3]],
    drop: [-12, 12],
    dropY: 15,
    view: [-16.5, -6, 16.5, 11.5],
    killY: -12,
    killX: 21,
  },
  {
    name: 'FORGE PIT',
    theme: 'spikes',
    accent: '#d62828',
    blocks: [
      [-15.5, -8, -14.0, 12],
      [14.0, -8, 15.5, 12],
      [-14.0, -8, -3.2, -1.0],
      [3.2, -8, 14.0, -1.0],
      [-3.2, -8, 3.2, -4.2],
      [-3.8, 2.2, 3.8, 2.6],
      [-14.0, 3.4, -9.0, 3.8],
      [9.0, 3.4, 14.0, 3.8],
      [-2.2, 5.4, 2.2, 5.8],
    ],
    movers: [],
    crumbles: [],
    spikes: [{ l: -3.1, r: 3.1, y: -4.2, down: false }],
    saws: [],
    pads: [],
    spawns: [
      [-7.8, -1.0], [7.8, -1.0], [-2.0, 2.6], [2.0, 2.6], [-11.5, 3.8], [11.5, 3.8],
      [0, 5.8], [-11.2, -1.0], [11.2, -1.0], [-5.2, -1.0], [5.2, -1.0],
    ],
    weaponSpawns: [[0, 6.3], [-11.5, 4.3], [11.5, 4.3]],
    drop: [-12, 12],
    dropY: 13,
    view: [-16, -7, 16, 10],
    killY: -12,
    killX: 21,
  },
  {
    name: 'BOUNCE HALL',
    theme: 'hall',
    accent: '#d97706',
    blocks: [
      [-14.0, -2.0, 14.0, 0],
      [-15.5, -2.0, -14.0, 13.5],
      [14.0, -2.0, 15.5, 13.5],
      [-15.5, 13.5, 15.5, 15.0],
      [-7.4, 3.6, -2.4, 4.0],
      [2.4, 3.6, 7.4, 4.0],
      [-2.8, 7.2, 2.8, 7.6],
      [-14.0, 7.6, -9.6, 8.0],
      [9.6, 7.6, 14.0, 8.0],
    ],
    movers: [],
    crumbles: [],
    spikes: [],
    saws: [],
    pads: [
      { l: -11.4, r: -9.4, y: 0, power: 20.5 },
      { l: -1.1, r: 1.1, y: 0, power: 19.5 },
      { l: 9.4, r: 11.4, y: 0, power: 20.5 },
    ],
    spawns: [
      [-5.5, 0], [5.5, 0], [-4.8, 4.0], [4.8, 4.0], [-11.8, 8.0], [11.8, 8.0],
      [0, 7.6], [-3.2, 0], [3.2, 0], [-12.6, 0], [12.6, 0], [-7.5, 0], [7.5, 0],
    ],
    weaponSpawns: [[0, 8.1], [-4.8, 4.5], [4.8, 4.5]],
    drop: [-12, 12],
    dropY: 11.5,
    view: [-16, -2, 16, 15],
    killY: -8,
    killX: 20,
  },
  {
    name: 'SAW MILL',
    theme: 'mill',
    accent: '#0f766e',
    blocks: [
      [-13.5, -8, 13.5, 0],
      [-9.5, 2.7, -4.0, 3.1],
      [4.0, 2.7, 9.5, 3.1],
      [-2.6, 5.4, 2.6, 5.8],
      [-16.8, -6, -14.8, -0.8],
      [14.8, -6, 16.8, -0.8],
    ],
    movers: [],
    crumbles: [],
    spikes: [],
    saws: [
      { x: -4.5, y: 8.6, r: 0.78, dx: 9.0, dy: 0, period: 360, phase: 0 },
    ],
    pads: [],
    spawns: [
      [-6.8, 0], [6.8, 0], [-6.8, 3.1], [6.8, 3.1], [0, 5.8], [-10.8, 0],
      [10.8, 0], [-2.8, 0], [2.8, 0], [-15.8, -0.8], [15.8, -0.8],
    ],
    weaponSpawns: [[0, 6.3], [-6.8, 3.6], [6.8, 3.6]],
    drop: [-12, 12],
    dropY: 14,
    view: [-18, -6, 18, 11.5],
    killY: -12,
    killX: 23,
  },
  {
    name: 'GRAND KEEP',
    theme: 'keep',
    accent: '#b45309',
    blocks: [
      [-11.5, -8, 11.5, 0],
      [-14.6, -8, -11.5, 2.4],
      [11.5, -8, 14.6, 2.4],
      [-2.6, 5.0, 2.6, 5.4],
      [-11.5, 5.6, -8.5, 6.0],
      [8.5, 5.6, 11.5, 6.0],
    ],
    movers: [],
    crumbles: [
      [-8.5, 2.4, -5.8, 2.85],
      [-5.8, 2.4, -3.1, 2.85],
      [3.1, 2.4, 5.8, 2.85],
      [5.8, 2.4, 8.5, 2.85],
    ],
    spikes: [],
    saws: [],
    pads: [],
    spawns: [
      [-6.0, 0], [6.0, 0], [-13.0, 2.4], [13.0, 2.4], [-2.2, 0], [2.2, 0],
      [0, 5.4], [-10.0, 6.0], [10.0, 6.0], [-9.2, 0], [9.2, 0],
    ],
    weaponSpawns: [[0, 5.9], [-10.0, 6.5], [10.0, 6.5]],
    drop: [-12, 12],
    dropY: 14,
    view: [-16.5, -6, 16.5, 11],
    killY: -12,
    killX: 21,
  },
  {
    name: 'SKY CITADEL',
    theme: 'sky',
    accent: '#0369a1',
    blocks: [
      [-7.6, -8, 7.6, 0],
      [-14.2, -8, -10.2, 0.8],
      [10.2, -8, 14.2, 0.8],
      [-5.4, 2.8, -2.0, 3.2],
      [2.0, 2.8, 5.4, 3.2],
      [-2.6, 5.4, 2.6, 5.8],
    ],
    movers: [
      { rect: [-10.0, -0.2, -7.8, 0.2], dx: 0, dy: 4.0, period: 280, phase: 0 },
      { rect: [7.8, -0.2, 10.0, 0.2], dx: 0, dy: 4.0, period: 280, phase: 3.141592653589793 },
    ],
    crumbles: [],
    spikes: [],
    saws: [],
    pads: [],
    spawns: [
      [-4.2, 0], [4.2, 0], [-12.2, 0.8], [12.2, 0.8], [-3.7, 3.2], [3.7, 3.2],
      [0, 5.8], [-1.6, 0], [1.6, 0], [-6.4, 0], [6.4, 0],
    ],
    weaponSpawns: [[0, 6.3], [-12.2, 1.3], [12.2, 1.3]],
    drop: [-12, 12],
    dropY: 15,
    view: [-16.5, -6, 16.5, 11.5],
    killY: -12,
    killX: 21,
  },
];

export const arenaDef = (state: StickState): ArenaDef =>
  ARENAS[state.arena.index] ?? ARENAS[0]!;

/** Offset along a ping-pong path, 0 → 1 → 0 over one period. */
export function pathFrac(t: number, period: number, phase: number): number {
  return (1 - dcos((TAU * t) / period + phase)) / 2;
}

export function sawPosition(
  saw: SawDef,
  t: number,
): { x: number; y: number } {
  const f = pathFrac(t, saw.period, saw.phase);
  return { x: saw.x + saw.dx * f, y: saw.y + saw.dy * f };
}

export function moverOffset(
  mover: MoverDef,
  t: number,
): { x: number; y: number } {
  const f = pathFrac(t, mover.period, mover.phase);
  return { x: mover.dx * f, y: mover.dy * f };
}

interface Phys {
  rapier: RapierApi;
  world: World;
}

function rectCollider(phys: Phys, rect: Rect) {
  const hw = (rect[2] - rect[0]) / 2;
  const hh = (rect[3] - rect[1]) / 2;
  return phys.rapier.ColliderDesc.cuboid(hw, hh)
    .setFriction(0.6)
    .setRestitution(0)
    .setCollisionGroups(WORLD_GROUPS);
}

export function buildArena(
  phys: Phys,
  index: number,
  tick: number,
): ArenaRuntime {
  const def = ARENAS[index] ?? ARENAS[0]!;
  const runtime: ArenaRuntime = {
    index,
    startTick: tick,
    bodies: [],
    movers: [],
    crumbles: [],
  };
  for (const rect of def.blocks) {
    const body = phys.world.createRigidBody(
      phys.rapier.RigidBodyDesc.fixed().setTranslation(
        (rect[0] + rect[2]) / 2,
        (rect[1] + rect[3]) / 2,
      ),
    );
    phys.world.createCollider(rectCollider(phys, rect), body);
    runtime.bodies.push(body.handle as number);
  }
  def.movers.forEach((mover, i) => {
    const off = moverOffset(mover, 0);
    const x = (mover.rect[0] + mover.rect[2]) / 2 + off.x;
    const y = (mover.rect[1] + mover.rect[3]) / 2 + off.y;
    const body = phys.world.createRigidBody(
      phys.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(x, y),
    );
    const collider = phys.world.createCollider(
      rectCollider(phys, mover.rect),
      body,
    );
    runtime.bodies.push(body.handle as number);
    const state: MoverState = {
      body: body.handle as number,
      collider: collider.handle as number,
      index: i,
      x,
      y,
      vx: 0,
      vy: 0,
    };
    runtime.movers.push(state);
  });
  def.crumbles.forEach((rect, i) => {
    const body = phys.world.createRigidBody(
      phys.rapier.RigidBodyDesc.fixed()
        .setTranslation((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2)
        .setCanSleep(false),
    );
    const collider = phys.world.createCollider(
      rectCollider(phys, rect).setDensity(2),
      body,
    );
    runtime.bodies.push(body.handle as number);
    const state: CrumbleState = {
      body: body.handle as number,
      collider: collider.handle as number,
      index: i,
      stress: 0,
      stage: 0,
      stageTick: tick,
    };
    runtime.crumbles.push(state);
  });
  return runtime;
}

export function destroyArena(world: World, arena: ArenaRuntime): void {
  for (const handle of arena.bodies) {
    const body = world.getRigidBody(handle);
    if (body) world.removeRigidBody(body);
  }
  arena.bodies = [];
  arena.movers = [];
  arena.crumbles = [];
}

const CRUMBLE_STRESS = 22;
const CRUMBLE_SHAKE = 42;

/** Advances movers and crumbling blocks. Returns crumble indices that just fell. */
export function updateArena(
  phys: Phys & { tick: number; dt: number },
  state: StickState,
  standing: ReadonlySet<number>,
): number[] {
  const def = arenaDef(state);
  const t = phys.tick + 1 - state.arena.startTick;
  for (const mover of state.arena.movers) {
    const mdef = def.movers[mover.index];
    const body = phys.world.getRigidBody(mover.body);
    if (!mdef || !body) continue;
    const off = moverOffset(mdef, t);
    const nx = (mdef.rect[0] + mdef.rect[2]) / 2 + off.x;
    const ny = (mdef.rect[1] + mdef.rect[3]) / 2 + off.y;
    mover.vx = (nx - mover.x) / phys.dt;
    mover.vy = (ny - mover.y) / phys.dt;
    mover.x = nx;
    mover.y = ny;
    body.setNextKinematicTranslation({ x: nx, y: ny });
  }

  const fell: number[] = [];
  for (const crumble of state.arena.crumbles) {
    const body = phys.world.getRigidBody(crumble.body);
    if (!body) continue;
    if (crumble.stage === 0) {
      if (standing.has(crumble.collider)) crumble.stress += 1;
      if (crumble.stress >= CRUMBLE_STRESS) {
        crumble.stage = 1;
        crumble.stageTick = phys.tick;
      }
    } else if (crumble.stage === 1) {
      if (phys.tick - crumble.stageTick >= CRUMBLE_SHAKE) {
        crumble.stage = 2;
        crumble.stageTick = phys.tick;
        body.setBodyType(phys.rapier.RigidBodyType.Dynamic, true);
        body.setGravityScale(1.4, true);
        body.setAngvel((crumble.index % 2 === 0 ? 1 : -1) * 0.6, true);
        fell.push(crumble.index);
      }
    } else if (crumble.stage === 2) {
      if (body.translation().y < def.killY - 6) {
        crumble.stage = 3;
        body.setEnabled(false);
      }
    }
  }
  return fell;
}

/** Collider handle → surface velocity, for carrying fighters on lifts. */
export function surfaceVelocity(
  state: StickState,
  collider: number,
): { x: number; y: number } | null {
  for (const mover of state.arena.movers) {
    if (mover.collider === collider) return { x: mover.vx, y: mover.vy };
  }
  return null;
}

export function crumbleShake(state: StickState, index: number, tick: number): number {
  const crumble = state.arena.crumbles[index];
  if (!crumble) return 0;
  if (crumble.stage === 1) return Math.min(1, (tick - crumble.stageTick) / CRUMBLE_SHAKE);
  if (crumble.stage === 0) return crumble.stress / CRUMBLE_STRESS * 0.15;
  return 0;
}

/** Point-to-segment distance helper (squared). */
export function segDist2(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  let t = len2 > 1e-9 ? ((px - ax) * abx + (py - ay) * aby) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = ax + abx * t - px;
  const cy = ay + aby * t - py;
  return cx * cx + cy * cy;
}

/** True when a standing capsule (feet → head segment) touches a lethal hazard. */
export function touchesHazard(
  state: StickState,
  tick: number,
  x: number,
  y: number,
  footY: number,
  headY: number,
): boolean {
  const def = arenaDef(state);
  for (const spike of def.spikes) {
    if (x < spike.l - 0.15 || x > spike.r + 0.15) continue;
    if (!spike.down && y - footY < spike.y + 0.32) return true;
    if (spike.down && y + headY > spike.y - 0.32) return true;
  }
  const t = tick - state.arena.startTick;
  for (const saw of def.saws) {
    const p = sawPosition(saw, t);
    const reach = saw.r + 0.2;
    if (segDist2(p.x, p.y, x, y - footY, x, y + headY) < reach * reach) {
      return true;
    }
  }
  return false;
}

export function padUnder(
  state: StickState,
  x: number,
  feetY: number,
): number {
  const def = arenaDef(state);
  for (let i = 0; i < def.pads.length; i++) {
    const pad = def.pads[i]!;
    if (x >= pad.l - 0.1 && x <= pad.r + 0.1 && Math.abs(feetY - pad.y) < 0.25) {
      return i;
    }
  }
  return -1;
}
