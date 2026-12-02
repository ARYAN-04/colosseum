import type {
  ColliderHandle,
  World,
} from '@dimforge/rapier2d-deterministic-compat';
import type { InputFrame } from './input';
import type { Rng } from './rng';

/**
 * The Rapier module, injected by the platform. Game code must use this object
 * for every runtime physics call; importing the wasm binding directly is
 * forbidden by the determinism linter.
 */
export type RapierApi = Omit<
  typeof import('@dimforge/rapier2d-deterministic-compat'),
  'default'
>;

/**
 * One collision event produced by the physics step that just finished.
 * Handles are stable for the lifetime of the world, including snapshot
 * restores, but the objects themselves must be resolved through the current
 * `world` on every tick.
 */
export interface CollisionEvent {
  readonly a: ColliderHandle;
  readonly b: ColliderHandle;
  readonly started: boolean;
}

export type SeatKind = 'human' | 'bot';

export interface SeatInfo {
  readonly seat: number;
  readonly kind: SeatKind;
  readonly label: string;
}

export interface SeatEvent {
  readonly type: 'join' | 'leave';
  readonly seat: number;
  readonly kind: SeatKind;
  readonly label: string;
}

export interface SeatInput {
  readonly seat: number;
  readonly kind: SeatKind;
  readonly label: string;
  readonly frame: InputFrame;
}

export interface HudPlayerScore {
  readonly seat: number;
  readonly label: string;
  readonly score: number;
  readonly alive: boolean;
  readonly kind?: SeatKind;
  readonly color?: string;
  readonly health?: number;
  readonly maxHealth?: number;
  readonly weapon?: string;
}

export interface HudSummary {
  readonly arena?: string;
  readonly phase?: string;
  readonly scores: readonly HudPlayerScore[];
  readonly banner?: {
    readonly title: string;
    readonly subtitle?: string;
  } | null;
}

export interface InitContext {
  readonly rapier: RapierApi;
  readonly world: World;
  readonly tick: number;
  /** Initial active seats sorted ascending by seat ID (may be empty). */
  readonly roster: readonly SeatInfo[];
  /** Count of initial seats (roster.length). */
  readonly seats: number;
}

export interface TickContext<S> {
  readonly rapier: RapierApi;
  readonly world: World;
  readonly state: S;
  /**
   * Active seats for this tick, sorted ascending by `seat` ID.
   * Seat IDs are arbitrary non-negative integers with no fixed upper bound.
   */
  readonly seatInputs: readonly SeatInput[];
  /**
   * Deterministic seat join/leave events stamped onto this tick, sorted by
   * seat ID (`leave` before `join` when both happen for the same seat).
   */
  readonly seatEvents: readonly SeatEvent[];
  /**
   * Backwards-compatible positional view of `seatInputs` frames in roster order.
   * Prefer `seatInputs` for sparse/unbounded seat IDs.
   */
  readonly inputs: readonly InputFrame[];
  /** Collisions observed by the step that finished before this tick. */
  readonly events: readonly CollisionEvent[];
  readonly tick: number;
  readonly dt: number;
  readonly rng: Rng;
}

export interface RenderContext<S> {
  readonly context: CanvasRenderingContext2D;
  readonly width: number;
  readonly height: number;
  readonly state: S;
  readonly world: World;
  readonly tick: number;
  /** Fraction (0..1) toward the next tick. Render-only interpolation hint. */
  readonly alpha: number;
}

/**
 * The only game surface the sandbox accepts. The platform owns the Rapier
 * world, snapshots, rollback and the event queue; the game owns simulation
 * rules and drawing.
 *
 * Rules that keep rollback correct:
 * - Never cache `world`, `RigidBody` or `Collider` objects across calls. Store
 *   numeric handles in state and resolve them through the current context.
 * - Never keep mutable module-level state. Everything that affects simulation
 *   belongs in the object returned by `init`.
 * - Never call `world.step()`; the platform steps after each `tick`.
 */
export interface GameModule<S = unknown> {
  readonly name: string;
  init(ctx: InitContext): S;
  tick(ctx: TickContext<S>): void;
  render(ctx: RenderContext<S>): void;
  /** Optional game-agnostic HUD summary for the host shell. */
  hud?(state: S): HudSummary;
}
