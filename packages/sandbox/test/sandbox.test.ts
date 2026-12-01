import { describe, expect, test } from 'bun:test';
import type { GameModule, InitContext, TickContext } from '../src/types';
import {
  BTN_ATTACK,
  BTN_DASH,
  BTN_GUARD,
  BTN_JUMP,
  BTN_THROW,
  decodeInput,
  encodeInput,
  hasButton,
  inputsEqual,
  neutralInput,
  type InputFrame,
} from '../src/input';
import { dacos, dasin, datan, datan2, dcos, dsin, PI } from '../src/math';
import { SeededRng } from '../src/rng';
import { RollbackSession } from '../src/rollback';
import { loadRapier, Simulation } from '../src/simulation';
import { hashValue } from '../src/hash';

interface BallState {
  balls: Record<number, number>;
  ground: number;
  frames: number;
  impulses: number;
}

class MultiBallGame implements GameModule<BallState> {
  readonly name = 'ball-probe';

  private spawnBall(
    rapier: InitContext['rapier'],
    world: InitContext['world'],
    seat: number,
  ): number {
    const ball = world.createRigidBody(
      rapier.RigidBodyDesc.dynamic().setTranslation((seat % 5) * 1.5 - 3, 3),
    );
    world.createCollider(rapier.ColliderDesc.ball(0.4), ball);
    return ball.handle;
  }

  init(ctx: InitContext): BallState {
    const ground = ctx.world.createRigidBody(
      ctx.rapier.RigidBodyDesc.fixed().setTranslation(0, -1),
    );
    ctx.world.createCollider(
      ctx.rapier.ColliderDesc.cuboid(20, 1).setFriction(0.8),
      ground,
    );

    const balls: Record<number, number> = {};
    for (const entry of ctx.roster) {
      balls[entry.seat] = this.spawnBall(ctx.rapier, ctx.world, entry.seat);
    }

    return { balls, ground: ground.handle, frames: 0, impulses: 0 };
  }

  tick(ctx: TickContext<BallState>): void {
    for (const event of ctx.seatEvents) {
      if (event.type === 'join' && ctx.state.balls[event.seat] === undefined) {
        ctx.state.balls[event.seat] = this.spawnBall(
          ctx.rapier,
          ctx.world,
          event.seat,
        );
      } else if (event.type === 'leave') {
        const handle = ctx.state.balls[event.seat];
        if (handle !== undefined) {
          const body = ctx.world.getRigidBody(handle);
          if (body) ctx.world.removeRigidBody(body);
          delete ctx.state.balls[event.seat];
        }
      }
    }

    for (const seatInput of ctx.seatInputs) {
      const handle = ctx.state.balls[seatInput.seat];
      if (handle === undefined) continue;
      const body = ctx.world.getRigidBody(handle);
      if (!body) continue;
      if (seatInput.frame.moveX !== 0) {
        body.applyImpulse({ x: seatInput.frame.moveX * 0.05, y: 0 }, true);
        ctx.state.impulses += 1;
      }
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

async function makeSim(
  seed = 7,
  history = 450,
  seats = 1,
): Promise<Simulation<BallState>> {
  const rapier = await loadRapier();
  return new Simulation<BallState>({
    rapier,
    module: new MultiBallGame(),
    seats,
    seed,
    history,
  });
}

const inputs: InputFrame[] = Array.from({ length: 400 }, (_, i) =>
  frame(
    i,
    i % 37 === 0 ? 1 : i % 53 === 0 ? -0.6 : 0,
    i % 11 === 0 ? BTN_ATTACK : 0,
  ),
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

  test('supports unbounded dynamic seat join/leave and snapshot transfer', async () => {
    const a = await makeSim(99, 200, 0);
    const b = await makeSim(99, 200, 0);

    // Join sparse seat IDs well beyond 2 (e.g. seats 0, 5, 17).
    a.step(new Map(), [
      { type: 'join', seat: 17, kind: 'human', label: 'P18' },
      { type: 'join', seat: 0, kind: 'human', label: 'P1' },
      { type: 'join', seat: 5, kind: 'bot', label: 'BOT' },
    ]);
    b.step(new Map(), [
      { type: 'join', seat: 5, kind: 'bot', label: 'BOT' },
      { type: 'join', seat: 0, kind: 'human', label: 'P1' },
      { type: 'join', seat: 17, kind: 'human', label: 'P18' },
    ]);

    expect(a.roster.map((r) => r.seat)).toEqual([0, 5, 17]);
    expect(a.hash()).toBe(b.hash());

    for (let i = 0; i < 60; i++) {
      const m = new Map<number, InputFrame>([
        [0, frame(i, 0.5)],
        [17, frame(i, -0.5)],
      ]);
      a.step(m);
      b.step(m);
    }
    expect(a.hash()).toBe(b.hash());

    // Transfer snapshot to a third late-joining node.
    const c = await makeSim(1, 200, 0);
    c.importSnapshot(a.exportSnapshot());
    expect(c.tick).toBe(a.tick);
    expect(c.hash()).toBe(a.hash());

    // Leave seat 5 on all nodes and continue.
    for (const node of [a, b, c]) {
      node.step(new Map(), [
        { type: 'leave', seat: 5, kind: 'bot', label: 'BOT' },
      ]);
    }
    expect(a.roster.map((r) => r.seat)).toEqual([0, 17]);
    expect(a.hash()).toBe(c.hash());

    a.destroy();
    b.destroy();
    c.destroy();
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

  test('RollbackSession converges two laptops with delayed inputs and drop-in join', async () => {
    const simA = await makeSim(42, 300, 2);
    const simB = await makeSim(42, 300, 2);
    const nodeA = new RollbackSession(simA);
    const nodeB = new RollbackSession(simB);

    // Simulated delayed packet queues between laptop A (seat 0) and laptop B (seat 1).
    const toB: Array<{ deliverAt: number; tick: number; seat: number; frame: InputFrame }> = [];
    const toA: Array<{ deliverAt: number; tick: number; seat: number; frame: InputFrame }> = [];
    const eventsToB: Array<{ deliverAt: number; tick: number; seat: number }> = [];

    for (let t = 0; t < 240; t++) {
      const f0 = frame(t, t % 40 < 18 ? 0.8 : -0.4, t % 25 === 0 ? BTN_DASH : 0);
      const f1 = frame(t, t % 50 < 25 ? -0.7 : 0.6, t % 31 === 0 ? BTN_THROW : 0);

      nodeA.setInput(t, 0, f0);
      nodeB.setInput(t, 1, f1);

      // Delay remote frames by 3 to 9 ticks with jitter.
      toB.push({ deliverAt: t + 3 + (t % 7), tick: t, seat: 0, frame: f0 });
      toA.push({ deliverAt: t + 4 + (t % 6), tick: t, seat: 1, frame: f1 });

      // Seat 8 drops in at tick 90 on Laptop A and arrives late on Laptop B.
      if (t === 90) {
        nodeA.scheduleSeatEvent(90, {
          type: 'join',
          seat: 8,
          kind: 'human',
          label: 'P9',
        });
        eventsToB.push({ deliverAt: 96, tick: 90, seat: 8 });
      }
      if (t >= 90) {
        const f8 = frame(t, t % 30 < 15 ? 1 : -1);
        nodeA.setInput(t, 8, f8);
        toB.push({ deliverAt: t + 5, tick: t, seat: 8, frame: f8 });
      }

      for (const pkt of toA) {
        if (pkt.deliverAt === t) nodeA.setInput(pkt.tick, pkt.seat, pkt.frame);
      }
      for (const pkt of toB) {
        if (pkt.deliverAt === t) nodeB.setInput(pkt.tick, pkt.seat, pkt.frame);
      }
      for (const ev of eventsToB) {
        if (ev.deliverAt === t) {
          nodeB.scheduleSeatEvent(ev.tick, {
            type: 'join',
            seat: ev.seat,
            kind: 'human',
            label: 'P9',
          });
        }
      }

      nodeA.advance();
      nodeB.advance();
    }

    // Flush remaining in-flight packets and reconcile.
    for (const pkt of toA) nodeA.setInput(pkt.tick, pkt.seat, pkt.frame);
    for (const pkt of toB) nodeB.setInput(pkt.tick, pkt.seat, pkt.frame);
    nodeA.syncNow();
    nodeB.syncNow();

    expect(nodeA.stats().rollbacks).toBeGreaterThan(0);
    expect(nodeB.stats().rollbacks).toBeGreaterThan(0);
    expect(simA.tick).toBe(240);
    expect(simB.tick).toBe(240);
    expect(simA.roster.map((r) => r.seat)).toEqual([0, 1, 8]);
    expect(simB.roster.map((r) => r.seat)).toEqual([0, 1, 8]);
    expect(simA.hash()).toBe(simB.hash());

    simA.destroy();
    simB.destroy();
  });
});

describe('input codec', () => {
  test('round-trips quantized frames and extended buttons in 8 bytes', () => {
    const source: InputFrame = {
      seq: 65535,
      buttons: BTN_JUMP | BTN_ATTACK | BTN_DASH | BTN_THROW,
      moveX: -1,
      moveY: 0.5,
      aimX: 0.25,
      aimY: 1,
    };
    const bytes = encodeInput(source);
    expect(bytes.byteLength).toBe(8);
    const decoded = decodeInput(bytes);
    expect(decoded.seq).toBe(65535);
    expect(decoded.buttons).toBe(BTN_JUMP | BTN_ATTACK | BTN_DASH | BTN_THROW);
    expect(decoded.moveX).toBe(-1);
    expect(decoded.moveY).toBeCloseTo(0.5, 1);
    expect(decoded.aimY).toBe(1);
    expect(hasButton(decoded, BTN_ATTACK)).toBe(true);
    expect(hasButton(decoded, BTN_DASH)).toBe(true);
    expect(hasButton(decoded, BTN_THROW)).toBe(true);
    expect(hasButton(decoded, BTN_GUARD)).toBe(false);
    expect(inputsEqual(source, decoded)).toBe(true);
  });

  test('rejects short payloads', () => {
    expect(() => decodeInput(new Uint8Array(4))).toThrow();
  });
});

describe('deterministic math', () => {
  test('dsin, dcos, datan, datan2, dasin, dacos match standard math closely', () => {
    for (let i = -10; i <= 10; i++) {
      const a = i * 0.63;
      expect(Math.abs(dsin(a) - Math.sin(a))).toBeLessThan(1e-8);
      expect(Math.abs(dcos(a) - Math.cos(a))).toBeLessThan(1e-8);
      expect(Math.abs(datan(a) - Math.atan(a))).toBeLessThan(1e-6);
    }
    const pairs: Array<[number, number]> = [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
      [0, 1],
      [0, -1],
      [1, 0],
      [-1, 0],
      [3.5, 0.2],
      [-0.2, 4.1],
    ];
    for (const [y, x] of pairs) {
      expect(Math.abs(datan2(y, x) - Math.atan2(y, x))).toBeLessThan(1e-6);
    }
    for (const v of [-1, -0.7, 0, 0.4, 0.95, 1]) {
      expect(Math.abs(dasin(v) - Math.asin(v))).toBeLessThan(1e-5);
      expect(Math.abs(dacos(v) - Math.acos(v))).toBeLessThan(1e-5);
    }
    expect(datan2(0, 0)).toBe(0);
    expect(datan2(0, -1)).toBeCloseTo(PI, 6);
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
