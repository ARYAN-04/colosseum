import { describe, expect, test } from 'bun:test';
import type { GameModule, InitContext, TickContext } from '../src/types';
import {
  BTN_ATTACK,
  BTN_GUARD,
  BTN_JUMP,
  decodeInput,
  encodeInput,
  hasButton,
  neutralInput,
  type InputFrame,
} from '../src/input';
import { SeededRng } from '../src/rng';
import { loadRapier, Simulation } from '../src/simulation';
import { hashValue } from '../src/hash';

interface BallState {
  ball: number;
  ground: number;
  frames: number;
  impulses: number;
}

class BallGame implements GameModule<BallState> {
  readonly name = 'ball-probe';

  init(ctx: InitContext): BallState {
    const ground = ctx.world.createRigidBody(
      ctx.rapier.RigidBodyDesc.fixed().setTranslation(0, -1),
    );
    ctx.world.createCollider(
      ctx.rapier.ColliderDesc.cuboid(20, 1).setFriction(0.8),
      ground,
    );

    const ball = ctx.world.createRigidBody(
      ctx.rapier.RigidBodyDesc.dynamic().setTranslation(0, 3),
    );
    ctx.world.createCollider(ctx.rapier.ColliderDesc.ball(0.4), ball);

    return { ball: ball.handle, ground: ground.handle, frames: 0, impulses: 0 };
  }

  tick(ctx: TickContext<BallState>): void {
    const body = ctx.world.getRigidBody(ctx.state.ball);
    if (!body) return;
    const input = ctx.inputs[0] ?? neutralInput();
    if (input.moveX !== 0) {
      body.applyImpulse({ x: input.moveX * 0.05, y: 0 }, true);
      ctx.state.impulses += 1;
    }
    ctx.state.frames += 1;
  }

  render(): void {}
}

const frame = (seq: number, moveX = 0, buttons = 0): InputFrame => ({
  seq,
  buttons,
  moveX,
  moveY: 0,
  aimX: 0,
  aimY: 0,
});

async function makeSim(seed = 7, history = 450): Promise<Simulation<BallState>> {
  const rapier = await loadRapier();
  return new Simulation<BallState>({
    rapier,
    module: new BallGame(),
    seats: 1,
    seed,
    history,
  });
}

const inputs: InputFrame[] = Array.from({ length: 400 }, (_, i) =>
  frame(i, i % 37 === 0 ? 1 : i % 53 === 0 ? -0.6 : 0, i % 11 === 0 ? BTN_ATTACK : 0),
);

describe('Simulation determinism', () => {
  test('two runs with identical inputs hash identically', async () => {
    const a = await makeSim();
    const b = await makeSim();
    for (let i = 0; i < 300; i++) {
      const input = inputs[i]!;
      a.step([input]);
      b.step([input]);
      if (i % 25 === 0) {
        expect(a.hash()).toBe(b.hash());
        expect(a.hashState()).toBe(b.hashState());
      }
    }
    expect(a.state.frames).toBe(300);
    expect(a.hash()).toBe(b.hash());
    a.destroy();
    b.destroy();
  });

  test('different seeds diverge only through rng consumers', async () => {
    const rapier = await loadRapier();
    class RngGame implements GameModule<{ draws: number[] }> {
      readonly name = 'rng-probe';
      init(): { draws: number[] } {
        return { draws: [] };
      }
      tick(ctx: TickContext<{ draws: number[] }>): void {
        ctx.state.draws.push(ctx.rng.u32() >>> 0);
      }
      render(): void {}
    }
    const a = new Simulation({
      rapier,
      module: new RngGame(),
      seats: 1,
      seed: 1,
    });
    const b = new Simulation({
      rapier,
      module: new RngGame(),
      seats: 2,
      seed: 2,
    });
    for (let i = 0; i < 10; i++) {
      a.step([neutralInput(i)]);
      b.step([neutralInput(i), neutralInput(i)]);
    }
    expect(a.hashState()).not.toBe(b.hashState());
    a.destroy();
    b.destroy();
  });
});

describe('rollback', () => {
  test('rewind and replay reproduces the original future', async () => {
    const sim = await makeSim();
    const hashes: number[] = [];
    for (let i = 0; i < 400; i++) {
      sim.step([inputs[i]!]);
      hashes.push(sim.hash());
    }
    const expected = hashes[399]!;

    sim.rewind(180);
    expect(sim.tick).toBe(180);
    for (let i = 180; i < 400; i++) {
      sim.step([inputs[i]!]);
    }
    expect(sim.tick).toBe(400);
    expect(sim.hash()).toBe(expected);
    sim.destroy();
  });

  test('rewinding discards newer snapshots', async () => {
    const sim = await makeSim();
    for (let i = 0; i < 100; i++) sim.step([inputs[i]!]);
    sim.rewind(50);
    expect(sim.tick).toBe(50);
    expect(sim.hasSnapshot(80)).toBe(false);
    expect(sim.hasSnapshot(50)).toBe(true);
    sim.destroy();
  });

  test('missing snapshots fail loudly', async () => {
    const sim = await makeSim(7, 60);
    for (let i = 0; i < 300; i++) sim.step([inputs[i]!]);
    expect(() => sim.rewind(0)).toThrow();
    sim.destroy();
  });
});

describe('input codec', () => {
  test('round-trips quantized frames in exactly 8 bytes', () => {
    const source: InputFrame = {
      seq: 65535,
      buttons: BTN_JUMP | BTN_ATTACK,
      moveX: -1,
      moveY: 0.5,
      aimX: 0.25,
      aimY: 1,
    };
    const bytes = encodeInput(source);
    expect(bytes.byteLength).toBe(8);
    const decoded = decodeInput(bytes);
    expect(decoded.seq).toBe(65535);
    expect(decoded.buttons).toBe(BTN_JUMP | BTN_ATTACK);
    expect(decoded.moveX).toBe(-1);
    expect(decoded.moveY).toBeCloseTo(0.5, 1);
    expect(decoded.aimY).toBe(1);
    expect(hasButton(decoded, BTN_ATTACK)).toBe(true);
    expect(hasButton(decoded, BTN_GUARD)).toBe(false);
  });

  test('rejects short payloads', () => {
    expect(() => decodeInput(new Uint8Array(4))).toThrow();
  });
});

describe('rng', () => {
  test('same seed reproduces; state restore resumes the stream', () => {
    const a = new SeededRng(42);
    const b = new SeededRng(42);
    const first = Array.from({ length: 20 }, () => a.u32());
    const state = a.state;
    const rest = Array.from({ length: 20 }, () => a.u32());
    expect(Array.from({ length: 20 }, () => b.u32())).toEqual(first);
    const c = new SeededRng(1);
    c.setState(state);
    expect(Array.from({ length: 20 }, () => c.u32())).toEqual(rest);
  });

  test('hash distinguishes ordered state', () => {
    expect(hashValue({ a: [1, 2] })).not.toBe(hashValue({ a: [2, 1] }));
    expect(hashValue({ a: 1, b: 2 })).toBe(hashValue({ b: 2, a: 1 }));
  });
});
