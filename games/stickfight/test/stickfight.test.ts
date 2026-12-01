import { describe, expect, test } from 'bun:test';
import {
  BTN_ATTACK,
  BTN_GUARD,
  BTN_JUMP,
  loadRapier,
  neutralInput,
  Simulation,
  type InputFrame,
} from '@colosseum/sandbox';
import { createStickfight, type StickState } from '../src';
import type { RapierApi } from '@colosseum/sandbox';

let rapier: RapierApi;

const getRapier = async (): Promise<RapierApi> => {
  rapier ??= await loadRapier();
  return rapier;
};

const frame = (
  seq: number,
  options: { moveX?: number; buttons?: number } = {},
): InputFrame => ({
  ...neutralInput(seq),
  moveX: options.moveX ?? 0,
  buttons: options.buttons ?? 0,
});

async function makeSim(
  spawnX = 4.5,
  history = 400,
): Promise<Simulation<StickState>> {
  return new Simulation({
    rapier: await getRapier(),
    module: createStickfight({ spawnX }),
    seats: 2,
    history,
  });
}

const torso = (sim: Simulation<StickState>, seat: number) => {
  const fighter = sim.state.fighters[seat]!;
  const body = sim.world.getRigidBody(fighter.rig.torso)!;
  return body;
};

describe('stickfight simulation', () => {
  test('is deterministic across two independent runs', async () => {
    const a = await makeSim();
    const b = await makeSim();
    for (let i = 0; i < 300; i++) {
      const inputs: InputFrame[] = [
        frame(i, {
          moveX: i % 80 < 25 ? 1 : i % 80 > 55 ? -1 : 0,
          buttons: i % 31 === 0 ? BTN_ATTACK : i % 97 === 0 ? BTN_JUMP : 0,
        }),
        frame(i, {
          moveX: i % 70 < 30 ? -1 : 0,
          buttons: i % 37 === 0 ? BTN_ATTACK : 0,
        }),
      ];
      a.step(inputs);
      b.step(inputs);
      if (i % 50 === 0) expect(a.hash()).toBe(b.hash());
    }
    expect(a.hash()).toBe(b.hash());
    a.destroy();
    b.destroy();
  });

  test('rewind and replay reproduces jointed physics exactly', async () => {
    const sim = await makeSim(4.5, 400);
    const inputsFor = (i: number): InputFrame[] => [
      frame(i, {
        moveX: i % 90 < 40 ? 1 : 0,
        buttons: i % 29 === 0 ? BTN_ATTACK : 0,
      }),
      frame(i, {
        moveX: i % 90 > 45 ? -1 : 0,
        buttons: i % 33 === 0 ? BTN_ATTACK : 0,
      }),
    ];

    for (let i = 0; i < 300; i++) sim.step(inputsFor(i));
    const expected = sim.hash();

    sim.rewind(120);
    expect(sim.tick).toBe(120);
    for (let i = 120; i < 300; i++) sim.step(inputsFor(i));
    expect(sim.hash()).toBe(expected);
    sim.destroy();
  });

  test('stands upright and stays in the arena', async () => {
    const sim = await makeSim();
    for (let i = 0; i < 240; i++) {
      sim.step([neutralInput(i), neutralInput(i)]);
    }
    for (const seat of [0, 1]) {
      const body = torso(sim, seat);
      expect(body.translation().y).toBeGreaterThan(0.9);
      expect(body.translation().y).toBeLessThan(1.2);
      expect(Math.abs(body.rotation())).toBeLessThan(0.2);
      const head = sim.world.getRigidBody(
        sim.state.fighters[seat]!.rig.head,
      )!;
      expect(head.translation().y).toBeGreaterThan(1.4);
      expect(sim.state.fighters[seat]!.grounded).toBe(true);
    }
    sim.destroy();
  });

  test('walks horizontally from input', async () => {
    const sim = await makeSim();
    for (let i = 0; i < 90; i++) {
      sim.step([frame(i, { moveX: 1 }), neutralInput(i)]);
    }
    expect(torso(sim, 0).translation().x).toBeGreaterThan(-2);
    expect(sim.state.fighters[0]!.grounded).toBe(true);
    sim.destroy();
  });

  test('jumps on the jump button edge', async () => {
    const sim = await makeSim();
    let peak = 0;
    for (let i = 0; i < 90; i++) {
      const buttons = i === 10 ? BTN_JUMP : 0;
      sim.step([frame(i, { buttons }), neutralInput(i)]);
      peak = Math.max(peak, torso(sim, 0).translation().y);
    }
    expect(peak).toBeGreaterThan(1.5);
    sim.destroy();
  });

  test('sword hits damage the opponent', async () => {
    const sim = await makeSim(0.5);
    for (let i = 0; i < 120; i++) {
      sim.step([
        frame(i, {
          moveX: 1,
          buttons: i % 30 === 0 ? BTN_ATTACK : 0,
        }),
        neutralInput(i),
      ]);
    }
    const p2 = sim.state.fighters[1]!;
    expect(p2.health).toBeLessThan(100);
    expect(sim.state.fighters[0]!.deaths).toBe(0);
    sim.destroy();
  });

  test('guard reduces incoming damage', async () => {
    const guarded = await makeSim(0.5);
    const open = await makeSim(0.5);
    for (let i = 0; i < 120; i++) {
      const attack = [
        frame(i, { moveX: 1, buttons: i % 30 === 0 ? BTN_ATTACK : 0 }),
        frame(i, {
          buttons: BTN_GUARD,
        }),
      ];
      guarded.step(attack);
      open.step([
        attack[0]!,
        frame(i, { moveX: 0 }),
      ]);
    }
    expect(guarded.state.fighters[1]!.health).toBeGreaterThan(
      open.state.fighters[1]!.health,
    );
    guarded.destroy();
    open.destroy();
  });
});

describe('stickfight match rules', () => {
  test('kills award points and respawn the victim', async () => {
    const sim = await makeSim(0.5);
    let kills = 0;
    let sawDeath = false;
    let sawRespawn = false;
    let wasAlive = true;
    for (let i = 0; i < 1800; i++) {
      sim.step([
        frame(i, {
          moveX: 1,
          buttons: i % 30 === 0 ? BTN_ATTACK : 0,
        }),
        neutralInput(i),
      ]);
      kills = Math.max(kills, sim.state.fighters[0]!.kills);
      const alive = sim.state.fighters[1]!.alive;
      if (!alive) sawDeath = true;
      if (sawDeath && alive && !wasAlive) sawRespawn = true;
      wasAlive = alive;
      sim.state.fighters.forEach((fighter) =>
        expect(fighter.health).toBeGreaterThanOrEqual(0),
      );
    }
    expect(kills).toBeGreaterThanOrEqual(1);
    expect(sim.state.fighters[1]!.deaths).toBeGreaterThanOrEqual(1);
    expect(sawDeath).toBe(true);
    expect(sawRespawn).toBe(true);
    sim.destroy();
  });

  test('rollback replays kills, respawns and scores exactly', async () => {
    const sim = await makeSim(0.5, 520);
    const inputsFor = (i: number): InputFrame[] => [
      frame(i, {
        moveX: 1,
        buttons: i % 30 === 0 ? BTN_ATTACK : 0,
      }),
      neutralInput(i),
    ];

    for (let i = 0; i < 420; i++) sim.step(inputsFor(i));
    const expected = sim.hash();
    expect(sim.state.fighters.some((fighter) => fighter.deaths > 0)).toBe(true);

    sim.rewind(200);
    for (let i = 200; i < 420; i++) sim.step(inputsFor(i));
    expect(sim.hash()).toBe(expected);
    sim.destroy();
  });
});
