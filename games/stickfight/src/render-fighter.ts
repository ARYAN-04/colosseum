import { clamp, datan2, dcos, dsin, PI } from '@colosseum/sandbox';
import type { World } from '@dimforge/rapier2d-deterministic-compat';
import { ATTACKS, BODY, GOLD, INK, PAPER, WEAPONS } from './constants';
import type { FighterState, WeaponKind } from './types';

/** 2-bone inverse kinematics for limbs (world units, y up). */
function solveIK(
  ax: number,
  ay: number,
  tx: number,
  ty: number,
  l1: number,
  l2: number,
  bend: number,
): { mx: number; my: number; ex: number; ey: number } {
  const dx = tx - ax;
  const dy = ty - ay;
  const raw = Math.sqrt(dx * dx + dy * dy);
  const maxD = l1 + l2 - 0.005;
  const minD = Math.abs(l1 - l2) + 0.005;
  const d = clamp(raw, minD, maxD);
  const ux = raw > 1e-5 ? dx / raw : 1;
  const uy = raw > 1e-5 ? dy / raw : 0;
  const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA)) * bend;
  const mx = ax + (ux * cosA - uy * sinA) * l1;
  const my = ay + (uy * cosA + ux * sinA) * l1;
  const ex = ax + ux * d;
  const ey = ay + uy * d;
  return { mx, my, ex, ey };
}

/** Draws a two-pass ink-outlined stick segment in world coordinates (y up). */
function limbSegment(
  g: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  width: number,
  color: string,
  outline = true,
): void {
  g.lineCap = 'round';
  g.lineJoin = 'round';
  if (outline) {
    g.strokeStyle = INK;
    g.lineWidth = width + 0.085;
    g.beginPath();
    g.moveTo(ax, -ay);
    g.lineTo(bx, -by);
    g.stroke();
  }
  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(ax, -ay);
  g.lineTo(bx, -by);
  g.stroke();
}

function limbChain(
  g: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  mx: number,
  my: number,
  ex: number,
  ey: number,
  width: number,
  color: string,
): void {
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = INK;
  g.lineWidth = width + 0.085;
  g.beginPath();
  g.moveTo(ax, -ay);
  g.lineTo(mx, -my);
  g.lineTo(ex, -ey);
  g.stroke();

  g.strokeStyle = color;
  g.lineWidth = width;
  g.beginPath();
  g.moveTo(ax, -ay);
  g.lineTo(mx, -my);
  g.lineTo(ex, -ey);
  g.stroke();
}

/**
 * Draws a weapon centered at its grip (x, y) oriented along `angle` (world y-up).
 * Used both for held weapons and dropped/thrown items.
 */
export function drawWeaponShape(
  g: CanvasRenderingContext2D,
  kind: WeaponKind,
  x: number,
  y: number,
  angle: number,
  scale = 1,
  pulse = 0,
): void {
  g.save();
  g.translate(x, -y);
  g.rotate(-angle);
  if (dcos(angle) < 0) {
    g.scale(scale, -scale);
  } else {
    g.scale(scale, scale);
  }

  if (pulse > 0) {
    g.save();
    g.strokeStyle = GOLD;
    g.globalAlpha = 0.45 + pulse * 0.35;
    g.lineWidth = 0.08 + pulse * 0.04;
    const len = WEAPONS[kind].length;
    g.beginPath();
    g.ellipse(len * 0.35, 0, len * 0.65, 0.26, 0, 0, PI * 2);
    g.stroke();
    g.restore();
  }

  switch (kind) {
    case 'sword': {
      g.lineCap = 'round';
      g.strokeStyle = INK;
      g.lineWidth = 0.13;
      g.beginPath();
      g.moveTo(-0.26, 0);
      g.lineTo(0.02, 0);
      g.stroke();

      g.strokeStyle = '#d62828';
      g.lineWidth = 0.06;
      g.beginPath();
      g.moveTo(-0.22, 0);
      g.lineTo(-0.04, 0);
      g.stroke();

      g.fillStyle = GOLD;
      g.strokeStyle = INK;
      g.lineWidth = 0.045;
      g.beginPath();
      g.rect(0, -0.15, 0.08, 0.3);
      g.fill();
      g.stroke();

      g.fillStyle = '#e8ecf2';
      g.strokeStyle = INK;
      g.lineWidth = 0.05;
      g.beginPath();
      g.moveTo(0.08, -0.055);
      g.quadraticCurveTo(0.75, -0.085, 1.32, -0.02);
      g.lineTo(1.22, 0.055);
      g.quadraticCurveTo(0.65, 0.04, 0.08, 0.045);
      g.closePath();
      g.fill();
      g.stroke();

      g.strokeStyle = '#ffffff';
      g.lineWidth = 0.025;
      g.beginPath();
      g.moveTo(0.14, -0.025);
      g.quadraticCurveTo(0.72, -0.05, 1.2, -0.015);
      g.stroke();
      break;
    }
    case 'spear': {
      g.lineCap = 'round';
      g.strokeStyle = INK;
      g.lineWidth = 0.125;
      g.beginPath();
      g.moveTo(-0.45, 0);
      g.lineTo(1.42, 0);
      g.stroke();

      g.strokeStyle = '#9a6b3e';
      g.lineWidth = 0.065;
      g.beginPath();
      g.moveTo(-0.42, 0);
      g.lineTo(1.4, 0);
      g.stroke();

      g.strokeStyle = '#e63946';
      g.lineWidth = 0.06;
      g.beginPath();
      g.moveTo(1.28, 0.02);
      g.quadraticCurveTo(1.16, 0.16, 1.0, 0.18);
      g.stroke();

      g.fillStyle = '#e8ecf2';
      g.strokeStyle = INK;
      g.lineWidth = 0.05;
      g.beginPath();
      g.moveTo(1.36, -0.11);
      g.lineTo(1.96, 0);
      g.lineTo(1.36, 0.11);
      g.lineTo(1.44, 0);
      g.closePath();
      g.fill();
      g.stroke();
      break;
    }
    case 'hammer': {
      g.lineCap = 'round';
      g.strokeStyle = INK;
      g.lineWidth = 0.14;
      g.beginPath();
      g.moveTo(-0.3, 0);
      g.lineTo(1.12, 0);
      g.stroke();

      g.strokeStyle = '#a47148';
      g.lineWidth = 0.075;
      g.beginPath();
      g.moveTo(-0.28, 0);
      g.lineTo(1.1, 0);
      g.stroke();

      g.fillStyle = '#52525b';
      g.strokeStyle = INK;
      g.lineWidth = 0.055;
      g.beginPath();
      g.rect(0.92, -0.34, 0.42, 0.68);
      g.fill();
      g.stroke();

      g.fillStyle = '#a1a1aa';
      g.fillRect(0.96, -0.29, 0.34, 0.12);
      g.fillStyle = GOLD;
      g.fillRect(1.06, -0.05, 0.14, 0.1);
      break;
    }
    case 'knives': {
      for (let i = -1; i <= 1; i++) {
        g.save();
        g.rotate(i * 0.24);
        g.fillStyle = '#e5e7eb';
        g.strokeStyle = INK;
        g.lineWidth = 0.045;
        g.beginPath();
        g.moveTo(0.06, -0.055);
        g.lineTo(0.55, 0);
        g.lineTo(0.06, 0.055);
        g.closePath();
        g.fill();
        g.stroke();

        g.strokeStyle = INK;
        g.lineWidth = 0.045;
        g.beginPath();
        g.arc(-0.08, 0, 0.065, 0, PI * 2);
        g.stroke();
        g.restore();
      }
      break;
    }
    case 'blaster': {
      g.fillStyle = '#27272a';
      g.strokeStyle = INK;
      g.lineWidth = 0.05;
      g.beginPath();
      g.moveTo(-0.06, 0.02);
      g.lineTo(-0.14, 0.24);
      g.lineTo(0.02, 0.24);
      g.lineTo(0.08, 0.04);
      g.closePath();
      g.fill();
      g.stroke();

      g.beginPath();
      g.rect(-0.1, -0.12, 0.72, 0.2);
      g.fill();
      g.stroke();

      g.fillStyle = GOLD;
      g.fillRect(0.06, -0.07, 0.44, 0.07);
      g.fillStyle = '#fef08a';
      g.fillRect(0.58, -0.09, 0.08, 0.14);
      break;
    }
  }
  g.restore();
}

function drawHeadbandTails(
  g: CanvasRenderingContext2D,
  f: FighterState,
  tick: number,
  r: number,
): void {
  const back = f.faceBlend >= 0 ? -1 : 1;
  const kx = back * r * 0.94;
  const ky = -r * 0.27;
  const swayX = clamp(-f.vx * 0.012, -0.09, 0.09);
  const swayY = clamp(f.vy * 0.01, -0.06, 0.06);
  const w1 = dsin(tick * 0.28 + f.seat) * 0.025;
  const w2 = dcos(tick * 0.24 + f.seat * 1.7) * 0.03;

  const strands: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
    [
      kx,
      ky,
      kx + back * 0.12 + swayX * 0.4,
      ky - 0.04 + swayY * 0.5 + w1,
      kx + back * 0.24 + swayX,
      ky - 0.05 + swayY + w1 * 1.4,
    ],
    [
      kx,
      ky + 0.01,
      kx + back * 0.15 + swayX * 0.5,
      ky + 0.05 + swayY * 0.5 + w2,
      kx + back * 0.3 + swayX * 1.1,
      ky + 0.11 + swayY + w2 * 1.4,
    ],
  ];

  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';

  for (const [x0, y0, cx, cy, x1, y1] of strands) {
    g.strokeStyle = INK;
    g.lineWidth = 0.044;
    g.beginPath();
    g.moveTo(x0, y0);
    g.quadraticCurveTo(cx, cy, x1, y1);
    g.stroke();

    g.strokeStyle = PAPER;
    g.lineWidth = 0.013;
    g.beginPath();
    g.moveTo(x0, y0);
    g.quadraticCurveTo(cx, cy, x1, y1);
    g.stroke();
  }

  g.fillStyle = INK;
  g.beginPath();
  g.arc(kx, ky, 0.032, 0, PI * 2);
  g.fill();
  g.restore();
}

function drawHead(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  f: FighterState,
  tick: number,
  dead: boolean,
  hurtFlash: boolean,
): void {
  g.save();
  g.translate(x, -y);
  g.rotate(-angle);

  const r = BODY.headR;
  drawHeadbandTails(g, f, tick, r);

  g.fillStyle = hurtFlash ? '#ffffff' : f.color;
  g.strokeStyle = INK;
  g.lineWidth = 0.065;
  g.beginPath();
  g.arc(0, 0, r, 0, PI * 2);
  g.fill();
  g.stroke();

  g.fillStyle = INK;
  g.fillRect(-r * 0.96, -r * 0.42, r * 1.92, r * 0.3);
  g.fillStyle = PAPER;
  g.fillRect(-r * 0.88, -r * 0.34, r * 1.76, r * 0.12);

  const exOff = f.faceBlend * 0.06;
  const ey = 0.02;
  if (dead) {
    g.strokeStyle = PAPER;
    g.lineWidth = 0.035;
    for (const side of [-0.055, 0.055]) {
      const cx = exOff + side;
      g.beginPath();
      g.moveTo(cx - 0.032, ey - 0.032);
      g.lineTo(cx + 0.032, ey + 0.032);
      g.moveTo(cx + 0.032, ey - 0.032);
      g.lineTo(cx - 0.032, ey + 0.032);
      g.stroke();
    }
  } else if (tick < f.stunUntil) {
    for (const side of [-0.055, 0.055]) {
      g.fillStyle = PAPER;
      g.strokeStyle = INK;
      g.lineWidth = 0.02;
      g.beginPath();
      g.arc(exOff + side, ey, 0.045, 0, PI * 2);
      g.fill();
      g.stroke();
      g.fillStyle = INK;
      g.beginPath();
      g.arc(exOff + side, ey, 0.018, 0, PI * 2);
      g.fill();
    }
  } else if (f.atk !== '' || tick < f.dashUntil) {
    g.strokeStyle = PAPER;
    g.lineWidth = 0.042;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(exOff - 0.075, ey - 0.025);
    g.lineTo(exOff - 0.015, ey + 0.015);
    g.moveTo(exOff + 0.075, ey - 0.025);
    g.lineTo(exOff + 0.015, ey + 0.015);
    g.stroke();
  } else {
    g.fillStyle = PAPER;
    for (const side of [-0.05, 0.055]) {
      g.beginPath();
      g.arc(exOff + side, ey, 0.032, 0, PI * 2);
      g.fill();
    }
  }

  g.restore();
}

function drawRagdoll(
  g: CanvasRenderingContext2D,
  world: World,
  f: FighterState,
  tick: number,
): void {
  const chest = world.getRigidBody(f.rig.torso);
  if (!chest || !chest.isEnabled()) return;

  const p = chest.translation();
  const a = chest.rotation();
  const upx = -dsin(a);
  const upy = dcos(a);
  const shoulderX = p.x + upx * 0.24;
  const shoulderY = p.y + upy * 0.24;
  const hipX = p.x - upx * 0.22;
  const hipY = p.y - upy * 0.22;

  const segEnds = (handle: number | undefined, half: number) => {
    if (handle === undefined) return null;
    const b = world.getRigidBody(handle);
    if (!b || !b.isEnabled()) return null;
    const bp = b.translation();
    const ba = b.rotation();
    const ux = -dsin(ba);
    const uy = dcos(ba);
    return {
      ax: bp.x + ux * half,
      ay: bp.y + uy * half,
      bx: bp.x - ux * half,
      by: bp.y - uy * half,
      cx: bp.x,
      cy: bp.y,
      a: ba,
    };
  };

  const parts = f.rig.parts;
  const half = BODY.limb;

  for (const idx of [1, 2, 5, 6]) {
    const s = segEnds(parts[idx], half);
    if (s) limbSegment(g, s.ax, s.ay, s.bx, s.by, 0.115, f.color);
  }

  limbSegment(g, hipX, hipY, shoulderX, shoulderY, 0.15, f.color);

  for (const idx of [3, 4, 7, 8]) {
    const s = segEnds(parts[idx], half);
    if (s) limbSegment(g, s.ax, s.ay, s.bx, s.by, 0.125, f.color);
  }

  const head = segEnds(parts[0], 0);
  if (head) {
    drawHead(g, head.cx, head.cy, head.a, f, tick, true, false);
  }
}

export function drawFighter(
  g: CanvasRenderingContext2D,
  world: World,
  f: FighterState,
  tick: number,
): void {
  if (!f.active) return;
  if (!f.alive) {
    drawRagdoll(g, world, f, tick);
    return;
  }

  if (f.trail.length >= 2) {
    for (let i = 0; i < f.trail.length; i += 2) {
      const tx = f.trail[i]!;
      const ty = f.trail[i + 1]!;
      const frac = (i / 2 + 1) / (f.trail.length / 2 + 1);
      g.save();
      g.globalAlpha = frac * 0.34;
      g.fillStyle = f.color;
      g.beginPath();
      g.arc(tx, -(ty + BODY.headY), BODY.headR * 0.9, 0, PI * 2);
      g.fill();
      limbSegment(
        g,
        tx,
        ty + BODY.hipY,
        tx,
        ty + BODY.shoulderY,
        0.14,
        f.color,
        false,
      );
      g.restore();
    }
  }

  const invulnBlink =
    tick < f.invulnUntil && tick >= f.dashUntil && ((tick >> 2) & 1) === 1;
  const hurtFlash = tick - f.hurtTick <= 4;
  const bodyColor = hurtFlash ? '#ffffff' : f.color;
  const alpha = invulnBlink ? 0.52 : 1;

  g.save();
  g.globalAlpha = alpha;

  let sx = 1;
  let sy = 1;
  const landAge = tick - f.landTick;
  const jumpAge = tick - f.jumpTick;
  if (landAge >= 0 && landAge < 7) {
    const k = 1 - landAge / 7;
    sx = 1 + k * 0.18;
    sy = 1 - k * 0.16;
  } else if (jumpAge >= 0 && jumpAge < 7) {
    const k = 1 - jumpAge / 7;
    sx = 1 - k * 0.14;
    sy = 1 + k * 0.16;
  }

  const lean = f.tumble
    ? f.angle
    : clamp(-f.vx * 0.028, -0.26, 0.26) + f.angle * 0.65;

  g.save();
  g.translate(f.x, -f.y);
  g.rotate(-lean);
  g.scale(sx, sy);

  const dir = f.faceBlend >= 0 ? 1 : -1;
  const atkWorldX = f.atkDirX * f.facing;
  const atkWorldY = f.atkDirY;
  const hipX = 0;
  const hipY = BODY.hipY;
  const shX = f.faceBlend * 0.04;
  const shY = BODY.shoulderY;
  const headX = shX + f.faceBlend * 0.03;
  const headY = BODY.headY;

  const speed = Math.abs(f.vx);
  const runAmp = f.grounded ? clamp(speed / 7.5, 0, 1) : 0;
  const phase = f.runPhase;
  const footBaseY = -BODY.footY;

  let bFootX = -0.18 * dir;
  let bFootY = footBaseY;
  let fFootX = 0.2 * dir;
  let fFootY = footBaseY;

  if (f.atk === 'kick') {
    const def = ATTACKS.kick;
    const t = clamp(
      (tick - f.atkStart) / (def.windup + def.active + def.recovery),
      0,
      1,
    );
    const ext = t < 0.55 ? clamp(t / 0.3, 0, 1) : clamp((1 - t) / 0.45, 0, 1);
    fFootX = atkWorldX * (0.25 + ext * 0.72);
    fFootY = hipY + atkWorldY * (0.2 + ext * 0.55) + 0.1 * ext;
    bFootX = -0.22 * dir;
    bFootY = footBaseY;
  } else if (f.atk === 'stomp') {
    fFootX = 0.1 * dir;
    fFootY = footBaseY - 0.12;
    bFootX = -0.2 * dir;
    bFootY = footBaseY + 0.22;
  } else if (!f.grounded) {
    if (f.wallDir !== 0) {
      fFootX = f.wallDir * 0.22;
      fFootY = footBaseY + 0.24;
      bFootX = -f.wallDir * 0.14;
      bFootY = footBaseY + 0.05;
    } else if (f.vy > 1) {
      fFootX = 0.24 * dir;
      fFootY = footBaseY + 0.26;
      bFootX = -0.22 * dir;
      bFootY = footBaseY + 0.08;
    } else {
      fFootX = 0.26 * dir;
      fFootY = footBaseY + 0.04;
      bFootX = -0.24 * dir;
      bFootY = footBaseY + 0.14;
    }
  } else if (runAmp > 0.08) {
    const s1 = dsin(phase);
    const c1 = dcos(phase);
    const s2 = dsin(phase + PI);
    const c2 = dcos(phase + PI);
    fFootX = s1 * 0.44 * runAmp * dir;
    fFootY = footBaseY + Math.max(0, c1) * 0.24 * runAmp;
    bFootX = s2 * 0.44 * runAmp * dir;
    bFootY = footBaseY + Math.max(0, c2) * 0.24 * runAmp;
  }

  let bHandX = -0.22 * dir;
  let bHandY = shY - 0.24;
  let fHandX = 0.28 * dir;
  let fHandY = shY - 0.18;
  let weaponAngle = dir > 0 ? 0.28 : PI - 0.28;

  if (f.guarding) {
    fHandX = 0.34 * dir;
    fHandY = shY + 0.04;
    bHandX = 0.22 * dir;
    bHandY = shY - 0.06;
    weaponAngle = dir > 0 ? 1.35 : PI - 1.35;
  } else if (f.atk !== '') {
    const elapsed = tick - f.atkStart;
    const baseAngle = datan2(atkWorldY, atkWorldX);
    if (f.atk === 'shoot') {
      const recoil = elapsed < 4 ? (4 - elapsed) * 0.04 : 0;
      fHandX = atkWorldX * (0.48 - recoil);
      fHandY = shY + atkWorldY * (0.48 - recoil);
      bHandX = -0.18 * dir;
      bHandY = shY - 0.2;
      weaponAngle = baseAngle;
    } else {
      const def = ATTACKS[f.atk];
      const total = def.windup + def.active + def.recovery;
      const swingSign = f.atkSwing || 1;
      if (f.atk === 'spear') {
        const thrust =
          elapsed < def.windup
            ? -0.25 * (elapsed / Math.max(1, def.windup))
            : elapsed < def.windup + def.active
              ? 0.56
              : 0.56 *
                (1 - (elapsed - def.windup - def.active) / Math.max(1, def.recovery));
        fHandX = atkWorldX * (0.26 + thrust);
        fHandY = shY + atkWorldY * (0.26 + thrust);
        bHandX = atkWorldX * (-0.1 + thrust * 0.5);
        bHandY = shY + atkWorldY * (-0.1 + thrust * 0.5);
        weaponAngle = baseAngle;
      } else if (f.atk === 'jab' || f.atk === 'cross' || f.atk === 'uppercut') {
        const ext =
          elapsed < def.windup
            ? -0.1
            : elapsed < def.windup + def.active
              ? 0.62
              : 0.62 *
                (1 - (elapsed - def.windup - def.active) / Math.max(1, def.recovery));
        const useBack = f.atk === 'cross';
        if (useBack) {
          bHandX = atkWorldX * (0.18 + ext);
          bHandY = shY + atkWorldY * (0.18 + ext);
          fHandX = -0.1 * dir;
          fHandY = shY - 0.12;
        } else {
          fHandX = atkWorldX * (0.18 + ext);
          fHandY = shY + atkWorldY * (0.18 + ext);
          bHandX = -0.22 * dir;
          bHandY = shY - 0.14;
        }
        weaponAngle = baseAngle;
      } else {
        let frac = 0;
        if (elapsed < def.windup) {
          frac = -0.2 * (elapsed / Math.max(1, def.windup));
        } else if (elapsed < def.windup + def.active) {
          frac = (elapsed - def.windup) / Math.max(1, def.active);
        } else {
          frac =
            1 +
            0.12 *
              ((elapsed - def.windup - def.active) /
                Math.max(1, total - def.windup - def.active));
        }
        const arc = def.arcFrom + (def.arcTo - def.arcFrom) * frac;
        weaponAngle = baseAngle + arc * swingSign * f.facing;
        fHandX = dcos(weaponAngle) * 0.42;
        fHandY = shY + dsin(weaponAngle) * 0.42;
        bHandX = dcos(weaponAngle) * 0.22 - 0.08 * dir;
        bHandY = shY + dsin(weaponAngle) * 0.22 - 0.08;
      }
    }
  } else if (f.wallDir !== 0 && !f.grounded) {
    fHandX = f.wallDir * 0.28;
    fHandY = shY + 0.18;
    bHandX = -f.wallDir * 0.22;
    bHandY = shY - 0.12;
    weaponAngle = f.wallDir > 0 ? 1.2 : PI - 1.2;
  } else if (runAmp > 0.08) {
    const sw = dsin(phase) * 0.28 * runAmp;
    fHandX = (0.24 - sw) * dir;
    fHandY = shY - 0.16 + Math.abs(sw) * 0.22;
    bHandX = (-0.2 + sw) * dir;
    bHandY = shY - 0.16 + Math.abs(sw) * 0.22;
    weaponAngle = dir > 0 ? 0.15 - sw * 0.4 : PI - 0.15 + sw * 0.4;
  } else {
    const breath = dsin(tick * 0.09 + f.seat) * 0.03;
    fHandX = 0.28 * dir;
    fHandY = shY - 0.16 + breath;
    bHandX = -0.22 * dir;
    bHandY = shY - 0.18 - breath;
    weaponAngle = dir > 0 ? 0.25 + breath : PI - 0.25 - breath;
  }

  const legLen = 0.36;
  const armLen = 0.3;
  // World y-up: positive bend curves knees forward (+dir) and negative bends elbows down/back (-dir).
  const bLeg = solveIK(hipX, hipY, bFootX, bFootY, legLen, legLen, dir);
  const fLeg = solveIK(hipX, hipY, fFootX, fFootY, legLen, legLen, dir);
  const bArm = solveIK(shX, shY, bHandX, bHandY, armLen, armLen, -dir);
  const fArm = solveIK(shX, shY, fHandX, fHandY, armLen, armLen, -dir);

  limbChain(g, hipX, hipY, bLeg.mx, bLeg.my, bLeg.ex, bLeg.ey, 0.115, bodyColor);
  limbChain(g, shX, shY, bArm.mx, bArm.my, bArm.ex, bArm.ey, 0.105, bodyColor);

  limbSegment(g, hipX, hipY, shX, shY, 0.15, bodyColor);

  limbChain(g, hipX, hipY, fLeg.mx, fLeg.my, fLeg.ex, fLeg.ey, 0.125, bodyColor);

  drawHead(g, headX, headY, 0, f, tick, false, hurtFlash);

  if (f.weapon !== '') {
    drawWeaponShape(g, f.weapon, fArm.ex, fArm.ey, weaponAngle, 1, 0);
  }

  limbChain(g, shX, shY, fArm.mx, fArm.my, fArm.ex, fArm.ey, 0.115, bodyColor);

  const parryFlash = tick - f.parryFlashTick <= 10;
  if (f.guarding || parryFlash) {
    const inParry = tick <= f.parryUntil || parryFlash;
    const center = f.facing > 0 ? 0 : PI;
    g.save();
    g.strokeStyle = inParry ? GOLD : PAPER;
    g.lineWidth = inParry ? 0.13 : 0.08;
    g.globalAlpha = inParry ? 0.92 : 0.7;
    g.beginPath();
    g.arc(0, -0.05, 0.85, -center - 0.85, -center + 0.85, false);
    g.stroke();

    g.strokeStyle = INK;
    g.lineWidth = 0.035;
    g.beginPath();
    g.arc(0, -0.05, 0.91, -center - 0.85, -center + 0.85, false);
    g.stroke();
    g.restore();
  }

  g.restore();

  const labelY = -(f.y + BODY.headY + 0.36);

  g.save();
  g.font = '800 0.28px system-ui, -apple-system, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'bottom';
  g.lineWidth = 0.06;
  g.strokeStyle = PAPER;
  g.strokeText(f.label, f.x, labelY);
  g.fillStyle = f.color;
  g.fillText(f.label, f.x, labelY);

  if ((f.weapon === 'knives' || f.weapon === 'blaster') && f.ammo > 0) {
    const maxAmmo = WEAPONS[f.weapon].ammo;
    const count = Math.min(f.ammo, maxAmmo);
    const pipR = 0.036;
    const spacing = 0.1;
    const startX = f.x - ((count - 1) * spacing) / 2;
    const pipY = labelY + 0.12;
    for (let i = 0; i < count; i++) {
      g.fillStyle = GOLD;
      g.strokeStyle = INK;
      g.lineWidth = 0.02;
      g.beginPath();
      g.arc(startX + i * spacing, pipY, pipR, 0, PI * 2);
      g.fill();
      g.stroke();
    }
  }
  g.restore();

  g.restore();
}
