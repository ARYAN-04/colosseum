import { describe, expect, test } from 'bun:test';
import { lintSource } from '../src/lint';

const lint = (source: string) => lintSource('game.ts', source);

describe('determinism linter', () => {
  test('accepts deterministic vector math', () => {
    const source = `
      import type { World } from '@dimforge/rapier2d-deterministic-compat';
      import { neutralInput } from '@colosseum/sandbox';
      export function step(world: World, x: number): number {
        const len = Math.sqrt(x * x + 1);
        const clamped = Math.max(0, Math.min(1, len));
        return Math.floor(clamped * 127);
      }
    `;
    expect(lint(source)).toEqual([]);
  });

  test('blocks Math.random', () => {
    const violations = lint('const x = Math.random();');
    expect(violations.map((v) => v.rule)).toContain('math');
  });

  test('blocks transcendental Math', () => {
    const violations = lint('const x = Math.sin(1) + Math.pow(2, 3);');
    expect(violations.filter((v) => v.rule === 'math')).toHaveLength(2);
  });

  test('blocks DOM and timers', () => {
    const violations = lint(`
      document.body.append('x');
      setTimeout(() => {}, 10);
      const t = Date.now();
      const c = new RTCPeerConnection();
    `);
    expect(
      violations.filter((v) => v.rule === 'browser-global').length,
    ).toBeGreaterThanOrEqual(4);
  });

  test('blocks runtime imports outside the sandbox', () => {
    const violations = lint(`import fs from 'node:fs';`);
    expect(violations.map((v) => v.rule)).toContain('import');
  });

  test('allows type-only imports outside the sandbox', () => {
    const violations = lint(
      `import type { Thing } from 'some-types'; export type X = Thing;`,
    );
    expect(violations).toEqual([]);
  });

  test('blocks async hooks and dynamic import', () => {
    const violations = lint(`
      export async function tick() { await Promise.resolve(); }
      const m = import('./x');
    `);
    const rules = violations.map((v) => v.rule);
    expect(rules).toContain('async');
    expect(rules).toContain('dynamic-import');
  });

  test('blocks Math aliasing and computed access', () => {
    const alias = lint('const m = Math; m.random();');
    expect(alias.map((v) => v.rule)).toContain('math-alias');
    const computed = lint('const x = Math["sin"](1);');
    expect(computed.map((v) => v.rule)).toContain('math');
  });

  test('does not flag property names that shadow banned globals', () => {
    const violations = lint(`
      const settings = { window: 1, document: 'x' };
      const value = settings.window + settings.document.length;
    `);
    expect(violations).toEqual([]);
  });
});
