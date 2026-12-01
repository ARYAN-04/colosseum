import type {
  ColliderHandle,
  RigidBody,
  World,
} from '@dimforge/rapier2d-deterministic-compat';
import { Hasher, hashValue } from './hash';
import type { InputFrame } from './input';
import { SeededRng, type RngState } from './rng';
import type {
  CollisionEvent,
  GameModule,
  RapierApi,
  TickContext,
} from './types';

export const DEFAULT_DT = 1 / 60;

export interface SimulationOptions<S> {
  readonly rapier: RapierApi;
  readonly module: GameModule<S>;
  readonly seats?: number;
  readonly seed?: number;
  readonly dt?: number;
  readonly gravity?: { x: number; y: number };
  /** Number of per-tick snapshots kept for rollback. */
  readonly history?: number;
}

interface Snapshot<S> {
  readonly tick: number;
  readonly world: Uint8Array;
  readonly state: S;
  readonly events: readonly CollisionEvent[];
  readonly rng: RngState;
}

let rapierPromise: Promise<RapierApi> | undefined;

/**
 * Loads the deterministic wasm build once per page/process. The compat build
 * inlines the wasm, so it works in Vite, Node and Bun without extra plugins.
 */
export function loadRapier(): Promise<RapierApi> {
  rapierPromise ??= import('@dimforge/rapier2d-deterministic-compat').then(
    async (mod) => {
      await mod.init();
      return mod.default as RapierApi;
    },
  );
  return rapierPromise;
}

/**
 * Owns the physics world, the snapshot ring and the rollback loop.
 *
 * Fixed-step order:
 *   1. `module.tick()` reads the previous step's collisions and input, then
 *      applies forces/impulses/teleports for the coming step.
 *   2. `world.step()` integrates.
 *   3. collisions are drained and stored for the next tick.
 *   4. state + world + rng + events are snapshotted under the new tick.
 *
 * Because the snapshot is taken after `world.step()`, no pending user forces
 * survive into it. Replaying from a snapshot cannot double-apply impulses.
 */
export class Simulation<S> {
  readonly rapier: RapierApi;
  readonly module: GameModule<S>;
  readonly seats: number;
  readonly dt: number;
  readonly history: number;

  world: World;
  state: S;
  tick = 0;

  private readonly eventQueue: import('@dimforge/rapier2d-deterministic-compat').EventQueue;
  private readonly rng: SeededRng;
  private events: CollisionEvent[] = [];
  private snapshots: Snapshot<S>[] = [];
  private destroyed = false;

  constructor(options: SimulationOptions<S>) {
    const {
      rapier,
      module,
      seats = 2,
      seed = 1,
      dt = DEFAULT_DT,
      gravity = { x: 0, y: -20 },
      history = 180,
    } = options;

    this.rapier = rapier;
    this.module = module;
    this.seats = seats;
    this.dt = dt;
    this.history = Math.max(2, history);
    this.rng = new SeededRng(seed);
    this.world = new rapier.World(gravity);
    this.eventQueue = new rapier.EventQueue(true);

    try {
      this.state = module.init({
        rapier,
        world: this.world,
        tick: 0,
        seats,
      });
    } catch (err) {
      this.world.free();
      throw err;
    }

    this.snapshots = [this.capture()];
  }

  /** Advances exactly one fixed tick. */
  step(inputs: readonly InputFrame[]): void {
    this.assertAlive();
    if (inputs.length !== this.seats) {
      throw new RangeError(
        `expected ${this.seats} input frames, got ${inputs.length}`,
      );
    }

    const ctx: TickContext<S> = {
      rapier: this.rapier,
      world: this.world,
      state: this.state,
      inputs,
      events: this.events,
      tick: this.tick,
      dt: this.dt,
      rng: this.rng,
    };
    this.module.tick(ctx);

    this.world.step(this.eventQueue);
    const events: CollisionEvent[] = [];
    this.eventQueue.drainCollisionEvents(
      (a: ColliderHandle, b: ColliderHandle, started: boolean) => {
        events.push({ a, b, started });
      },
    );
    this.events = events;
    this.tick += 1;
    this.record(this.capture());
  }

  /**
   * Restores the snapshot taken at `tick`, discarding newer snapshots. Callers
   * then replay the affected inputs by calling `step()` up to the present.
   */
  rewind(tick: number): void {
    this.assertAlive();
    const snapshot = this.findSnapshot(tick);
    if (!snapshot) {
      throw new RangeError(
        `no snapshot for tick ${tick}; oldest is ${this.snapshots[0]?.tick}`,
      );
    }

    this.world.free();
    this.world = this.rapier.World.restoreSnapshot(snapshot.world);
    this.state = structuredClone(snapshot.state);
    this.events = snapshot.events.map((event) => ({ ...event }));
    this.rng.setState(snapshot.rng);
    this.tick = snapshot.tick;
    this.snapshots = this.snapshots.filter((s) => s.tick <= tick);
  }

  hasSnapshot(tick: number): boolean {
    return this.findSnapshot(tick) !== undefined;
  }

  get oldestSnapshotTick(): number {
    return this.snapshots[0]?.tick ?? this.tick;
  }

  /** FNV-1a over tick, every body transform/velocity and game state. */
  hash(): number {
    this.assertAlive();
    const hasher = new Hasher();
    hasher.u32(this.tick);
    this.world.bodies.forEach((body: RigidBody) => {
      const t = body.translation();
      const v = body.linvel();
      hasher.byte(body.isSleeping() ? 1 : 0);
      hasher.f64(t.x);
      hasher.f64(t.y);
      hasher.f64(body.rotation());
      hasher.f64(v.x);
      hasher.f64(v.y);
      hasher.f64(body.angvel());
    });
    hasher.u32(hashValue(this.state));
    return hasher.h >>> 0;
  }

  hashState(): number {
    return hashValue(this.state);
  }

  get snapshotBytes(): number {
    let total = 0;
    for (const snapshot of this.snapshots) total += snapshot.world.byteLength;
    return total;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.world.free();
    this.snapshots = [];
  }

  private capture(): Snapshot<S> {
    return {
      tick: this.tick,
      world: this.world.takeSnapshot(),
      state: structuredClone(this.state),
      events: this.events.map((event) => ({ ...event })),
      rng: this.rng.state,
    };
  }

  private record(snapshot: Snapshot<S>): void {
    this.snapshots.push(snapshot);
    const overflow = this.snapshots.length - this.history;
    if (overflow > 0) this.snapshots.splice(0, overflow);
  }

  private findSnapshot(tick: number): Snapshot<S> | undefined {
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      const snapshot = this.snapshots[i];
      if (snapshot && snapshot.tick === tick) return snapshot;
    }
    return undefined;
  }

  private assertAlive(): void {
    if (this.destroyed) throw new Error('simulation has been destroyed');
  }
}
