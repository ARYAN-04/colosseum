import type {
  ColliderHandle,
  RigidBody,
  World,
} from '@dimforge/rapier2d-deterministic-compat';
import { Hasher, hashValue } from './hash';
import { neutralInput, type InputFrame } from './input';
import { SeededRng, type RngState } from './rng';
import type {
  CollisionEvent,
  GameModule,
  RapierApi,
  SeatEvent,
  SeatInfo,
  SeatInput,
  TickContext,
} from './types';

export const DEFAULT_DT = 1 / 60;

export interface SimulationOptions<S> {
  readonly rapier: RapierApi;
  readonly module: GameModule<S>;
  /** Initial roster of seats. Takes precedence over `seats`. */
  readonly roster?: readonly SeatInfo[];
  /** Shorthand to create `seats` initial human seats (0..seats-1). */
  readonly seats?: number;
  readonly seed?: number;
  readonly dt?: number;
  readonly gravity?: { x: number; y: number };
  /** Number of per-tick snapshots kept for rollback. */
  readonly history?: number;
}

export interface SerializedSnapshot<S> {
  readonly tick: number;
  readonly world: Uint8Array;
  readonly state: S;
  readonly events: readonly CollisionEvent[];
  readonly rng: RngState;
  readonly roster: readonly SeatInfo[];
}

export type StepInputs =
  | ReadonlyMap<number, InputFrame>
  | readonly SeatInput[]
  | readonly InputFrame[];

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

function defaultRoster(count: number): SeatInfo[] {
  const out: SeatInfo[] = [];
  for (let i = 0; i < count; i++) {
    out.push({ seat: i, kind: 'human', label: `P${i + 1}` });
  }
  return out;
}

function sortRoster(roster: readonly SeatInfo[]): SeatInfo[] {
  return [...roster]
    .map((entry) => ({ seat: entry.seat, kind: entry.kind, label: entry.label }))
    .sort((a, b) => a.seat - b.seat);
}

function normalizeSeatEvents(events: readonly SeatEvent[]): SeatEvent[] {
  if (events.length === 0) return [];
  const copy = events.map((event) => ({
    type: event.type,
    seat: event.seat,
    kind: event.kind,
    label: event.label,
  }));
  copy.sort((a, b) => {
    if (a.seat !== b.seat) return a.seat - b.seat;
    if (a.type === b.type) return 0;
    return a.type === 'leave' ? -1 : 1;
  });
  return copy;
}

function isSeatInputArray(
  inputs: StepInputs,
): inputs is readonly SeatInput[] {
  if (!Array.isArray(inputs) || inputs.length === 0) return false;
  const first = inputs[0] as unknown;
  return (
    typeof first === 'object' &&
    first !== null &&
    'seat' in first &&
    'frame' in first
  );
}

/**
 * Owns the physics world, the snapshot ring, the dynamic seat roster and the
 * rollback loop.
 *
 * Fixed-step order:
 *   1. `seatEvents` update the active roster deterministically.
 *   2. `module.tick()` reads previous collisions, seat events and inputs, then
 *      applies forces/impulses/teleports for the coming step.
 *   3. `world.step()` integrates.
 *   4. collisions are drained and stored for the next tick.
 *   5. state + world + rng + events + roster are snapshotted under the new tick.
 */
export class Simulation<S> {
  readonly rapier: RapierApi;
  readonly module: GameModule<S>;
  readonly dt: number;
  readonly history: number;

  world: World;
  state: S;
  tick = 0;

  private readonly eventQueue: import('@dimforge/rapier2d-deterministic-compat').EventQueue;
  private readonly rng: SeededRng;
  private _roster: SeatInfo[];
  private events: CollisionEvent[] = [];
  private snapshots: SerializedSnapshot<S>[] = [];
  private _snapshotsEnabled = true;
  private destroyed = false;

  constructor(options: SimulationOptions<S>) {
    const {
      rapier,
      module,
      roster,
      seats,
      seed = 1,
      dt = DEFAULT_DT,
      gravity = { x: 0, y: -20 },
      history = 180,
    } = options;

    this.rapier = rapier;
    this.module = module;
    this.dt = dt;
    this.history = Math.max(2, history);
    this.rng = new SeededRng(seed);
    this.world = new rapier.World(gravity);
    this.eventQueue = new rapier.EventQueue(true);
    this._roster = roster
      ? sortRoster(roster)
      : seats !== undefined
        ? defaultRoster(seats)
        : [];

    try {
      this.state = module.init({
        rapier,
        world: this.world,
        tick: 0,
        roster: this.roster,
        seats: this._roster.length,
      });
    } catch (err) {
      this.world.free();
      throw err;
    }

    this.snapshots = [this.capture()];
  }

  get roster(): readonly SeatInfo[] {
    return this._roster;
  }

  get seats(): number {
    return this._roster.length;
  }

  get snapshotsEnabled(): boolean {
    return this._snapshotsEnabled;
  }

  set snapshotsEnabled(enabled: boolean) {
    if (this._snapshotsEnabled === enabled) return;
    this._snapshotsEnabled = enabled;
    if (enabled && !this.destroyed) {
      this.snapshots = [this.capture()];
    } else if (!enabled) {
      this.snapshots = [];
    }
  }

  /** Advances exactly one fixed tick. */
  step(
    inputs: StepInputs = new Map(),
    seatEvents: readonly SeatEvent[] = [],
  ): void {
    this.assertAlive();
    const normalizedEvents = normalizeSeatEvents(seatEvents);
    if (normalizedEvents.length > 0) {
      this.applySeatEvents(normalizedEvents);
    }

    const seatInputs = this.buildSeatInputs(inputs);
    const positionalInputs = seatInputs.map((entry) => entry.frame);

    const ctx: TickContext<S> = {
      rapier: this.rapier,
      world: this.world,
      state: this.state,
      seatInputs,
      seatEvents: normalizedEvents,
      inputs: positionalInputs,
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
    if (this._snapshotsEnabled) {
      this.record(this.capture());
    }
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

    this.restoreFromSnapshot(snapshot);
    this.snapshots = this.snapshots.filter((s) => s.tick <= tick);
  }

  /** Returns a deep-cloned snapshot of the current tick for network transfer. */
  exportSnapshot(): SerializedSnapshot<S> {
    this.assertAlive();
    const latest = this.snapshots[this.snapshots.length - 1];
    if (latest && latest.tick === this.tick) {
      return {
        tick: latest.tick,
        world: new Uint8Array(latest.world),
        state: structuredClone(latest.state),
        events: latest.events.map((event) => ({ ...event })),
        rng: { ...latest.rng },
        roster: sortRoster(latest.roster),
      };
    }
    return this.capture();
  }

  /** Replaces the entire simulation from a network snapshot and resets history. */
  importSnapshot(snapshot: SerializedSnapshot<S>): void {
    this.assertAlive();
    const normalized: SerializedSnapshot<S> = {
      tick: snapshot.tick,
      world: new Uint8Array(snapshot.world),
      state: structuredClone(snapshot.state),
      events: snapshot.events.map((event) => ({ ...event })),
      rng: { ...snapshot.rng },
      roster: sortRoster(snapshot.roster),
    };
    this.restoreFromSnapshot(normalized);
    this.snapshots = [normalized];
  }

  hasSnapshot(tick: number): boolean {
    return this.findSnapshot(tick) !== undefined;
  }

  get oldestSnapshotTick(): number {
    return this.snapshots[0]?.tick ?? this.tick;
  }

  /** FNV-1a over tick, roster, every body transform/velocity and game state. */
  hash(): number {
    this.assertAlive();
    const hasher = new Hasher();
    hasher.u32(this.tick);
    hasher.u32(hashValue(this._roster));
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

  private applySeatEvents(events: readonly SeatEvent[]): void {
    const map = new Map<number, SeatInfo>();
    for (const seat of this._roster) {
      map.set(seat.seat, seat);
    }
    for (const event of events) {
      if (event.type === 'leave') {
        map.delete(event.seat);
      } else {
        map.set(event.seat, {
          seat: event.seat,
          kind: event.kind,
          label: event.label,
        });
      }
    }
    this._roster = sortRoster(Array.from(map.values()));
  }

  private buildSeatInputs(inputs: StepInputs): SeatInput[] {
    if (inputs instanceof Map) {
      return this._roster.map((entry) => ({
        seat: entry.seat,
        kind: entry.kind,
        label: entry.label,
        frame: inputs.get(entry.seat) ?? neutralInput(),
      }));
    }

    if (isSeatInputArray(inputs)) {
      const bySeat = new Map<number, InputFrame>();
      for (const item of inputs) {
        bySeat.set(item.seat, item.frame);
      }
      return this._roster.map((entry) => ({
        seat: entry.seat,
        kind: entry.kind,
        label: entry.label,
        frame: bySeat.get(entry.seat) ?? neutralInput(),
      }));
    }

    const array = inputs as readonly InputFrame[];
    if (array.length > 0 && array.length !== this._roster.length) {
      throw new RangeError(
        `expected ${this._roster.length} input frames, got ${array.length}`,
      );
    }
    return this._roster.map((entry, index) => ({
      seat: entry.seat,
      kind: entry.kind,
      label: entry.label,
      frame: array[index] ?? neutralInput(),
    }));
  }

  private restoreFromSnapshot(snapshot: SerializedSnapshot<S>): void {
    this.world.free();
    this.world = this.rapier.World.restoreSnapshot(snapshot.world);
    this.state = structuredClone(snapshot.state);
    this.events = snapshot.events.map((event) => ({ ...event }));
    this.rng.setState(snapshot.rng);
    this._roster = sortRoster(snapshot.roster);
    this.tick = snapshot.tick;
  }

  private capture(): SerializedSnapshot<S> {
    return {
      tick: this.tick,
      world: this.world.takeSnapshot(),
      state: structuredClone(this.state),
      events: this.events.map((event) => ({ ...event })),
      rng: this.rng.state,
      roster: sortRoster(this._roster),
    };
  }

  private record(snapshot: SerializedSnapshot<S>): void {
    this.snapshots.push(snapshot);
    const overflow = this.snapshots.length - this.history;
    if (overflow > 0) this.snapshots.splice(0, overflow);
  }

  private findSnapshot(tick: number): SerializedSnapshot<S> | undefined {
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
