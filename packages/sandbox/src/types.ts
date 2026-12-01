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

export interface InitContext {
  readonly rapier: RapierApi;
  readonly world: World;
  readonly tick: number;
  readonly seats: number;
}

export interface TickContext<S> {
  readonly rapier: RapierApi;
  readonly world: World;
  readonly state: S;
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
}
