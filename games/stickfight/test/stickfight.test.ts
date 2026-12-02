import { describe, expect, test } from 'bun:test';
import {
  BTN_ATTACK,
  BTN_DASH,
  BTN_GUARD,
  BTN_JUMP,
  BTN_START,
  BTN_THROW,
  loadRapier,
  neutralInput,
  Simulation,
  type InputFrame,
  type RapierApi,
  type SeatEvent,
  type SeatInfo,
} from '@colosseum/sandbox';
import { ARENAS, createStickfight, type StickfightOptions, type StickState } from '../src';
import { RULES } from '../src/constants';

let rapier: RapierApi;

const getRapier = async (): Promise<RapierApi> => {
  rapier ??= await loadRapier();
  return rapier;
};

const frame = (
  seq: number,
  options: { moveX?: number; moveY?: number; buttons?: number } = {},
): InputFrame => ({
  ...neutralInput(seq),
  moveX: options.moveX ?? 0,
  moveY: options.moveY ?? 0,
  buttons: options.buttons ?? 0,
});

async function makeSim(opts: {
  module?: StickfightOptions;
  roster?: readonly SeatInfo[];
  seats?: number;
  history?: number;
  seed?: number;
} = {}): Promise<Simulation<StickState>> {
  return new Simulation({
    rapier: await getRapier(),
    module: createStickfight(opts.module),
    roster: opts.roster,
    seats: opts.roster ? undefined : (opts.seats ?? 2),
    history: opts.history ?? 400,
    seed: opts.seed ?? 1337,
  });
}

const bySeat = (sim: Simulation<StickState>, seat: number) =>
  sim.state.fighters.find((f) => f.seat === seat)!;

const torso = (sim: Simulation<StickState>, seat: number) =>
  sim.world.getRigidBody(bySeat(sim, seat).rig.torso)!;

describe('stickfight determinism & rollback', () => {
  test('is bit-exact deterministic across 4 sparse seats (humans + bots + weapons + hazards)', async () => {
    const roster: SeatInfo[] = [
      { seat: 0, kind: 'human', label: 'P1' },
      { seat: 3, kind: 'bot', label: 'BOT-A' },
      { seat: 7, kind: 'human', label: 'P2' },
      { seat: 14, kind: 'bot', label: 'BOT-B' },
    ];
    const a = await makeSim({
      module: { arena: 5, rotate: true, drops: true },
      roster,
      seed: 4242,
    });
    const b = await makeSim({
      module: { arena: 5, rotate: true, drops: true },
      roster,
      seed: 4242,
    });

    for (let i = 0; i < 420; i++) {
      const inputs = new Map<number, InputFrame>([
        [
          0,
          frame(i, {
            moveX: i % 90 < 40 ? 1 : -1,
            buttons:
              (i % 23 === 0 ? BTN_ATTACK : 0) |
              (i % 61 === 0 ? BTN_JUMP : 0) |
              (i % 113 === 0 ? BTN_DASH : 0),
          }),
        ],
        [
          7,
          frame(i, {
            moveX: i % 80 < 35 ? -1 : 1,
            buttons:
              (i % 29 === 0 ? BTN_ATTACK : 0) |
              (i % 71 === 0 ? BTN_GUARD : 0) |
              (i % 97 === 0 ? BTN_THROW : 0),
          }),
        ],
      ]);
      a.step(inputs);
      b.step(inputs);
      if (i % 60 === 0) expect(a.hash()).toBe(b.hash());
    }
    expect(a.hash()).toBe(b.hash());
    a.destroy();
    b.destroy();
  });

  test('rollback rewind/replay matches across combat, ragdolls, arena swap, and join/leave', async () => {
    const roster: SeatInfo[] = [
      { seat: 1, kind: 'bot', label: 'BOT-1' },
      { seat: 4, kind: 'bot', label: 'BOT-2' },
    ];
    const sim = await makeSim({
      module: { arena: 0, rotate: true, drops: true },
      roster,
      history: 600,
      seed: 9001,
    });

    const eventsFor = (i: number): SeatEvent[] => {
      if (i === 90) {
        return [{ type: 'join', seat: 9, kind: 'human', label: 'P3' }];
      }
      if (i === 240) {
        return [{ type: 'leave', seat: 4, kind: 'bot', label: 'BOT-2' }];
      }
      if (i === 300) {
        return [{ type: 'join', seat: 12, kind: 'bot', label: 'BOT-3' }];
      }
      return [];
    };

    const inputsFor = (i: number): Map<number, InputFrame> =>
      new Map([
        [
          9,
          frame(i, {
            moveX: i % 60 < 30 ? -1 : 1,
            buttons: (i % 19 === 0 ? BTN_ATTACK : 0) | (i % 45 === 0 ? BTN_JUMP : 0),
          }),
        ],
      ]);

    for (let i = 0; i < 420; i++) {
      sim.step(inputsFor(i), eventsFor(i));
    }
    const expected = sim.hash();

    sim.rewind(80);
    expect(sim.tick).toBe(80);
    for (let i = 80; i < 420; i++) {
      sim.step(inputsFor(i), eventsFor(i));
    }
    expect(sim.hash()).toBe(expected);
    sim.destroy();
  });
});

describe('stickfight movement & combat mechanics', () => {
  test('stands upright, walks, faces direction, jumps, and dashes', async () => {
    const sim = await makeSim({
      module: { arena: 0, rotate: false, drops: false },
      seats: 2,
    });

    // Settle on DOJO STEPS floor
    for (let i = 0; i < 40; i++) sim.step([neutralInput(i), neutralInput(i)]);
    const f0 = bySeat(sim, 0);
    expect(f0.grounded).toBe(true);
    expect(Math.abs(torso(sim, 0).rotation())).toBeLessThan(0.15);

    const startX = f0.x;
    for (let i = 40; i < 80; i++) {
      sim.step([frame(i, { moveX: 1 }), neutralInput(i)]);
    }
    expect(f0.x).toBeGreaterThan(startX + 2);
    expect(f0.facing).toBe(1);

    // Flip facing left
    for (let i = 80; i < 95; i++) {
      sim.step([frame(i, { moveX: -1 }), neutralInput(i)]);
    }
    expect(f0.facing).toBe(-1);

    // Jump
    let peakY = f0.y;
    for (let i = 95; i < 140; i++) {
      const buttons = i >= 95 && i < 110 ? BTN_JUMP : 0;
      sim.step([frame(i, { buttons }), neutralInput(i)]);
      peakY = Math.max(peakY, f0.y);
    }
    expect(peakY).toBeGreaterThan(2.5);

    // Dash gives speed burst and invulnerability
    const preDashX = f0.x;
    sim.step([frame(140, { moveX: 1, buttons: BTN_DASH }), neutralInput(140)]);
    expect(f0.invulnUntil).toBeGreaterThan(sim.tick);
    for (let i = 141; i < 152; i++) {
      sim.step([frame(i, { moveX: 1 }), neutralInput(i)]);
    }
    expect(f0.x).toBeGreaterThan(preDashX + 2);
    sim.destroy();
  });

  test('double jump via jump button reaches higher than a single jump', async () => {
    const single = await makeSim({
      module: { arena: 0, rotate: false, drops: false },
      seats: 2,
    });
    const double = await makeSim({
      module: { arena: 0, rotate: false, drops: false },
      seats: 2,
    });
    for (let i = 0; i < 30; i++) {
      single.step([neutralInput(i), neutralInput(i)]);
      double.step([neutralInput(i), neutralInput(i)]);
    }
    let singlePeak = 0;
    let doublePeak = 0;
    for (let i = 30; i < 110; i++) {
      const holdFirst = i >= 30 && i < 46;
      const holdSecond = i >= 52 && i < 68;
      single.step([
        frame(i, { buttons: holdFirst ? BTN_JUMP : 0 }),
        neutralInput(i),
      ]);
      double.step([
        frame(i, { buttons: holdFirst || holdSecond ? BTN_JUMP : 0 }),
        neutralInput(i),
      ]);
      singlePeak = Math.max(singlePeak, bySeat(single, 0).y);
      doublePeak = Math.max(doublePeak, bySeat(double, 0).y);
    }
    expect(doublePeak).toBeGreaterThan(singlePeak + 2);
    single.destroy();
    double.destroy();
  });

  test('wall climb works with both jump and dash on the side of a wall', async () => {
    // TWIN TOWERS has tall vertical climbable tower walls (y = -1.5..3.8 at x = -5.8)
    // and DOJO STEPS has a deep climbable outer wall at x = -10.5 (y = -8..0).
    const sim = await makeSim({
      module: { arena: 0, rotate: false, drops: false },
      seats: 2,
    });
    // Step once so Rapier's query pipeline indexes the arena colliders.
    sim.step([neutralInput(0), neutralInput(0)]);
    const f0 = bySeat(sim, 0);
    // Position f0 right against the outer left wall of the main dojo island (x = -10.5, below deck).
    const body = torso(sim, 0);
    body.setTranslation({ x: -10.82, y: -5.0 }, true);
    body.setLinvel({ x: 0, y: -2 }, true);
    sim.step([frame(1, { moveX: 1 }), neutralInput(1)]);
    expect(f0.wallDir).toBe(1);

    // Climb up the wall using Jump while holding toward the wall.
    let jumpPeak = f0.y;
    for (let i = 2; i < 28; i++) {
      const jump = i >= 2 && i < 22 ? BTN_JUMP : 0;
      sim.step([frame(i, { moveX: 1, buttons: jump }), neutralInput(i)]);
      jumpPeak = Math.max(jumpPeak, f0.y);
    }
    expect(jumpPeak).toBeGreaterThan(-2.5);

    // Reset against the lower wall and climb straight up using Dash while hugging the wall.
    body.setTranslation({ x: -10.82, y: -5.0 }, true);
    body.setLinvel({ x: 0, y: -2 }, true);
    f0.dashCooldownUntil = -1;
    f0.airDashUsed = true;
    sim.step([frame(30, { moveX: 1 }), neutralInput(30)]);
    expect(f0.wallDir).toBe(1);

    let dashPeak = f0.y;
    for (let i = 31; i < 46; i++) {
      const dash = i === 31 ? BTN_DASH : 0;
      sim.step([frame(i, { moveX: 1, buttons: dash }), neutralInput(i)]);
      dashPeak = Math.max(dashPeak, f0.y);
    }
    expect(dashPeak).toBeGreaterThan(-2.5);
    sim.destroy();
  });

  test('melee attacks damage opponent and guard/parry mitigates or stuns', async () => {
    const setupClose = async () => {
      const sim = await makeSim({
        module: { arena: 0, rotate: false, drops: false },
        seats: 2,
      });
      // Walk both fighters toward center until within jab range and past spawn invuln
      for (let i = 0; i < 80; i++) {
        const f0 = bySeat(sim, 0);
        const f1 = bySeat(sim, 1);
        const dist = f1.x - f0.x;
        if (dist <= 0.95 && sim.tick >= 52) break;
        const move = dist > 0.95 ? 1 : 0;
        sim.step([frame(i, { moveX: move }), frame(i, { moveX: -move })]);
      }
      return sim;
    };

    // Open hit vs guarded hit
    const openSim = await setupClose();
    const guardSim = await setupClose();
    const parrySim = await setupClose();

    const startTick = openSim.tick;
    // Hold guard well before attack so guardSim is blocking (past parry window)
    for (let i = 0; i < 20; i++) {
      openSim.step([neutralInput(startTick + i), neutralInput(startTick + i)]);
      guardSim.step([
        neutralInput(startTick + i),
        frame(startTick + i, { buttons: BTN_GUARD }),
      ]);
      parrySim.step([neutralInput(startTick + i), neutralInput(startTick + i)]);
    }

    // Attack on tick +20; parrySim presses guard right as attack lands
    for (let i = 20; i < 36; i++) {
      const atk = i === 20 ? BTN_ATTACK : 0;
      openSim.step([
        frame(startTick + i, { buttons: atk }),
        neutralInput(startTick + i),
      ]);
      guardSim.step([
        frame(startTick + i, { buttons: atk }),
        frame(startTick + i, { buttons: BTN_GUARD }),
      ]);
      parrySim.step([
        frame(startTick + i, { buttons: atk }),
        frame(startTick + i, { buttons: i >= 21 ? BTN_GUARD : 0 }),
      ]);
    }

    expect(bySeat(openSim, 1).health).toBeLessThan(RULES.maxHealth);
    expect(bySeat(guardSim, 1).health).toBeGreaterThan(bySeat(openSim, 1).health);
    expect(bySeat(parrySim, 1).health).toBe(RULES.maxHealth);
    expect(bySeat(parrySim, 0).stunUntil).toBeGreaterThan(startTick + 22);

    openSim.destroy();
    guardSim.destroy();
    parrySim.destroy();
  });

  test('weapon pickup and throw works', async () => {
    const sim = await makeSim({
      module: { arena: 0, rotate: false, drops: true },
      seats: 2,
    });
    const f0 = bySeat(sim, 0);
    // Give f0 a sword and verify throwing spawns a dangerous item
    f0.weapon = 'sword';
    f0.ammo = 0;
    const beforeItems = sim.state.items.length;
    sim.step([frame(0, { moveX: 1, buttons: BTN_THROW }), neutralInput(0)]);
    expect(bySeat(sim, 0).weapon).toBe('');
    expect(sim.state.items.length).toBe(beforeItems + 1);
    const thrown = sim.state.items[sim.state.items.length - 1]!;
    expect(thrown.dangerous).toBe(true);
    expect(thrown.thrower).toBe(0);
    sim.destroy();
  });
});

describe('stickfight rounds, hazards, and bots', () => {
  test('ring-out spawns 9-part ragdoll, awards round point, and rotates arena', async () => {
    const sim = await makeSim({
      module: { rotate: true, drops: false },
      seats: 2,
    });
    const startArena = sim.state.arena.index;

    // Run fighter 1 right off the edge of DOJO STEPS
    let sawKo = false;
    let sawRagdoll = false;
    for (let i = 0; i < 400; i++) {
      sim.step([neutralInput(i), frame(i, { moveX: 1 })]);
      const f1 = bySeat(sim, 1);
      if (!f1.alive && f1.rig.parts.length === 9) sawRagdoll = true;
      if (sim.state.phase === 'ko') {
        sawKo = true;
        break;
      }
    }

    expect(sawRagdoll).toBe(true);
    expect(sawKo).toBe(true);
    expect(bySeat(sim, 0).score).toBe(1);
    expect(sim.module.hud?.(sim.state).phase).toBe('KO!');
    expect(sim.module.hud?.(sim.state).arena).toBe(ARENAS[startArena]!.name);

    // Press START to skip KO hold into Round 2
    sim.step([frame(999, { buttons: BTN_START }), neutralInput(999)]);
    expect(sim.state.phase).toBe('fight');
    expect(sim.state.round).toBe(2);
    expect(sim.state.arena.index).not.toBe(startArena);
    expect(bySeat(sim, 1).alive).toBe(true);
    sim.destroy();
  });

  test('spike pit hazard kills fighters on contact', async () => {
    const sim = await makeSim({
      module: { arena: 3, rotate: false, drops: false },
      seats: 2,
    });
    // Walk fighter 0 right off the left platform into the spikes below
    let died = false;
    for (let i = 0; i < 240; i++) {
      sim.step([frame(i, { moveX: 1 }), neutralInput(i)]);
      if (!bySeat(sim, 0).alive) {
        died = true;
        break;
      }
    }
    expect(died).toBe(true);
    sim.destroy();
  });

  test('empty → practice → fight → leave lifecycle via seatEvents', async () => {
    const sim = await makeSim({
      module: { arena: 0, rotate: false, drops: false },
      roster: [],
    });
    expect(sim.state.phase).toBe('empty');
    expect(sim.module.hud?.(sim.state).phase).toBe('WAITING');

    sim.step(new Map(), [{ type: 'join', seat: 2, kind: 'human', label: 'P1' }]);
    expect(sim.state.phase).toBe('practice');
    expect(sim.module.hud?.(sim.state).phase).toBe('PRACTICE');
    expect(sim.state.banner?.title).toBe('PRACTICE');

    for (let i = 0; i < 160; i++) sim.step(new Map());
    expect(sim.state.banner).toBeNull();

    sim.step(new Map(), [{ type: 'join', seat: 5, kind: 'bot', label: 'BOT' }]);
    expect(sim.state.phase).toBe('fight');
    expect(sim.state.round).toBe(1);

    // Mid-round joiner parks until next round; if an active fighter leaves,
    // the parked fighter must not stall the round.
    sim.step(new Map(), [{ type: 'join', seat: 9, kind: 'bot', label: 'BOT-2' }]);
    expect(bySeat(sim, 9).active).toBe(false);
    sim.step(new Map(), [{ type: 'leave', seat: 5, kind: 'bot', label: 'BOT' }]);
    expect(sim.state.phase).toBe('fight');
    expect(bySeat(sim, 9).active).toBe(true);

    sim.step(new Map(), [{ type: 'leave', seat: 9, kind: 'bot', label: 'BOT-2' }]);
    expect(sim.state.phase).toBe('practice');
    expect(sim.state.fighters.length).toBe(1);

    sim.step(new Map(), [{ type: 'leave', seat: 2, kind: 'human', label: 'P1' }]);
    expect(sim.state.phase).toBe('empty');
    expect(sim.state.fighters.length).toBe(0);
    sim.destroy();
  });

  test('bots autonomously fight and produce damage or KOs', async () => {
    const sim = await makeSim({
      module: { arena: 0, rotate: true, drops: true },
      roster: [
        { seat: 0, kind: 'bot', label: 'BOT-1' },
        { seat: 1, kind: 'bot', label: 'BOT-2' },
      ],
      seed: 777,
    });
    let sawAction = false;
    for (let i = 0; i < 600; i++) {
      sim.step(new Map());
      if (
        sim.state.fighters.some(
          (f) => f.health < RULES.maxHealth || !f.alive || f.score > 0,
        )
      ) {
        sawAction = true;
        break;
      }
    }
    expect(sawAction).toBe(true);
    sim.destroy();
  });
});
