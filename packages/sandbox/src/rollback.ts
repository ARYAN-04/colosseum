import {
  inputsEqual,
  neutralInput,
  normalizeInput,
  type InputFrame,
} from './input';
import type { SerializedSnapshot, Simulation } from './simulation';
import type { SeatEvent } from './types';

export interface RollbackStats {
  readonly tick: number;
  readonly rollbacks: number;
  readonly replayedTicks: number;
  readonly maxRewind: number;
  readonly oldestSnapshotTick: number;
}

export interface AdvanceResult {
  readonly rolledBackFrom: number | null;
  readonly replayedTicks: number;
}

function eventKey(event: SeatEvent): string {
  return `${event.type}:${event.seat}:${event.kind}:${event.label}`;
}

function sameEvents(a: readonly SeatEvent[], b: readonly SeatEvent[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (eventKey(a[i]!) !== eventKey(b[i]!)) return false;
  }
  return true;
}

/**
 * Deterministic multi-node rollback driver built on `Simulation<S>`.
 *
 * Each laptop node feeds its own seats' inputs for the current tick, receives
 * tick-stamped inputs and seat events from peer laptops, predicts missing
 * remote inputs by repeating the seat's latest prior confirmed frame, and
 * rewinds/replays whenever a late input or seat event diverges from prediction.
 */
export class RollbackSession<S> {
  readonly sim: Simulation<S>;

  private confirmedInputs = new Map<number, Map<number, InputFrame>>();
  private appliedInputs = new Map<number, Map<number, InputFrame>>();
  private confirmedEvents = new Map<number, SeatEvent[]>();
  private appliedEvents = new Map<number, SeatEvent[]>();
  private dirtyFromTick: number | null = null;

  private rollbackCount = 0;
  private totalReplayed = 0;
  private maxRewindDepth = 0;

  constructor(sim: Simulation<S>) {
    this.sim = sim;
  }

  /** Records a confirmed input frame for `seat` at `tick` (local or remote). */
  setInput(tick: number, seat: number, rawFrame: InputFrame): boolean {
    if (tick < this.sim.oldestSnapshotTick) return false;
    const frame = normalizeInput(rawFrame);
    let tickMap = this.confirmedInputs.get(tick);
    if (!tickMap) {
      tickMap = new Map();
      this.confirmedInputs.set(tick, tickMap);
    }
    const existing = tickMap.get(seat);
    if (existing && inputsEqual(existing, frame)) {
      return false;
    }
    tickMap.set(seat, frame);

    if (tick < this.sim.tick) {
      const applied = this.appliedInputs.get(tick)?.get(seat);
      if (!applied || !inputsEqual(applied, frame)) {
        this.markDirty(tick);
        return true;
      }
    }
    return false;
  }

  /** Schedules a deterministic seat join/leave event at `tick`. */
  scheduleSeatEvent(tick: number, event: SeatEvent): boolean {
    if (tick < this.sim.oldestSnapshotTick) return false;
    let list = this.confirmedEvents.get(tick);
    if (!list) {
      list = [];
      this.confirmedEvents.set(tick, list);
    }
    const key = eventKey(event);
    if (list.some((item) => eventKey(item) === key)) {
      return false;
    }
    list.push({ ...event });
    list.sort((a, b) => {
      if (a.seat !== b.seat) return a.seat - b.seat;
      if (a.type === b.type) return 0;
      return a.type === 'leave' ? -1 : 1;
    });

    if (tick < this.sim.tick) {
      const applied = this.appliedEvents.get(tick) ?? [];
      if (!sameEvents(applied, list)) {
        this.markDirty(tick);
        return true;
      }
    }
    return false;
  }

  /** Replays any invalidated past ticks, then steps forward by one tick. */
  advance(): AdvanceResult {
    let rolledBackFrom: number | null = null;
    let replayedTicks = 0;

    const currentTick = this.sim.tick;
    if (this.dirtyFromTick !== null && this.dirtyFromTick < currentTick) {
      const targetRewind = Math.max(
        this.dirtyFromTick,
        this.sim.oldestSnapshotTick,
      );
      if (targetRewind < currentTick && this.sim.hasSnapshot(targetRewind)) {
        rolledBackFrom = targetRewind;
        const depth = currentTick - targetRewind;
        this.rollbackCount += 1;
        this.maxRewindDepth = Math.max(this.maxRewindDepth, depth);
        this.sim.rewind(targetRewind);
        while (this.sim.tick < currentTick) {
          this.stepOneTick();
          replayedTicks += 1;
        }
        this.totalReplayed += replayedTicks;
      }
    }
    this.dirtyFromTick = null;

    this.stepOneTick();
    this.prune();

    return { rolledBackFrom, replayedTicks };
  }

  /** Only resolves pending rollbacks without advancing to a new tick. */
  syncNow(): AdvanceResult {
    let rolledBackFrom: number | null = null;
    let replayedTicks = 0;
    const currentTick = this.sim.tick;
    if (this.dirtyFromTick !== null && this.dirtyFromTick < currentTick) {
      const targetRewind = Math.max(
        this.dirtyFromTick,
        this.sim.oldestSnapshotTick,
      );
      if (targetRewind < currentTick && this.sim.hasSnapshot(targetRewind)) {
        rolledBackFrom = targetRewind;
        const depth = currentTick - targetRewind;
        this.rollbackCount += 1;
        this.maxRewindDepth = Math.max(this.maxRewindDepth, depth);
        this.sim.rewind(targetRewind);
        while (this.sim.tick < currentTick) {
          this.stepOneTick();
          replayedTicks += 1;
        }
        this.totalReplayed += replayedTicks;
      }
    }
    this.dirtyFromTick = null;
    return { rolledBackFrom, replayedTicks };
  }

  exportSnapshot(): SerializedSnapshot<S> {
    return this.sim.exportSnapshot();
  }

  importSnapshot(snapshot: SerializedSnapshot<S>): void {
    this.sim.importSnapshot(snapshot);
    this.confirmedInputs.clear();
    this.appliedInputs.clear();
    this.confirmedEvents.clear();
    this.appliedEvents.clear();
    this.dirtyFromTick = null;
  }

  stats(): RollbackStats {
    return {
      tick: this.sim.tick,
      rollbacks: this.rollbackCount,
      replayedTicks: this.totalReplayed,
      maxRewind: this.maxRewindDepth,
      oldestSnapshotTick: this.sim.oldestSnapshotTick,
    };
  }

  private markDirty(tick: number): void {
    if (this.dirtyFromTick === null || tick < this.dirtyFromTick) {
      this.dirtyFromTick = tick;
    }
  }

  private predictForSeat(tick: number, seat: number): InputFrame {
    const exact = this.confirmedInputs.get(tick)?.get(seat);
    if (exact) return exact;
    // Search backward for the latest confirmed input for this seat.
    for (let t = tick - 1; t >= this.sim.oldestSnapshotTick; t--) {
      const prior = this.confirmedInputs.get(t)?.get(seat);
      if (prior) return prior;
    }
    return neutralInput();
  }

  private stepOneTick(): void {
    const tick = this.sim.tick;
    const events = this.confirmedEvents.get(tick) ?? [];

    // Compute the seats that will be active on this tick so predictions cover
    // freshly joined seats too.
    const activeSeats = new Set<number>();
    for (const entry of this.sim.roster) activeSeats.add(entry.seat);
    for (const event of events) {
      if (event.type === 'leave') activeSeats.delete(event.seat);
      else activeSeats.add(event.seat);
    }

    const resolved = new Map<number, InputFrame>();
    for (const seat of activeSeats) {
      resolved.set(seat, this.predictForSeat(tick, seat));
    }

    this.appliedInputs.set(tick, resolved);
    if (events.length > 0) {
      this.appliedEvents.set(
        tick,
        events.map((event) => ({ ...event })),
      );
    } else {
      this.appliedEvents.delete(tick);
    }

    this.sim.step(resolved, events);
  }

  private prune(): void {
    const floor = this.sim.oldestSnapshotTick;
    for (const key of this.confirmedInputs.keys()) {
      if (key < floor) this.confirmedInputs.delete(key);
    }
    for (const key of this.appliedInputs.keys()) {
      if (key < floor) this.appliedInputs.delete(key);
    }
    for (const key of this.confirmedEvents.keys()) {
      if (key < floor) this.confirmedEvents.delete(key);
    }
    for (const key of this.appliedEvents.keys()) {
      if (key < floor) this.appliedEvents.delete(key);
    }
  }
}
