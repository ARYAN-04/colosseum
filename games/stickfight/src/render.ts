import {
  clamp,
  datan2,
  dcos,
  dsin,
  PI,
  TAU,
  type RenderContext,
} from '@colosseum/sandbox';
import {
  arenaDef,
  crumbleShake,
  moverOffset,
  sawPosition,
  type ArenaDef,
  type Rect,
} from './arenas';
import { BLOOD, GOLD, INK, PAPER } from './constants';
import { drawFighter, drawWeaponShape } from './render-fighter';
import type { Effect, ItemState, ProjectileState, StickState } from './types';

function drawBackdrop(
  g: CanvasRenderingContext2D,
  def: ArenaDef,
  state: StickState,
  w: number,
  h: number,
): void {
  g.fillStyle = PAPER;
  g.fillRect(0, 0, w, h);

  g.save();
  g.strokeStyle = 'rgba(20, 20, 20, 0.045)';
  g.lineWidth = 1;
  const step = 34;
  const ox = (-(state.cam.x * 12) % step + step) % step;
  const oy = ((state.cam.y * 12) % step + step) % step;
  g.beginPath();
  for (let x = ox; x < w; x += step) {
    g.moveTo(x, 0);
    g.lineTo(x, h);
  }
  for (let y = oy; y < h; y += step) {
    g.moveTo(0, y);
    g.lineTo(w, y);
  }
  g.stroke();

  const px = -state.cam.x * 4;
  const baseY = h * 0.78 + state.cam.y * 2;
  g.fillStyle = def.accent;
  g.globalAlpha = 0.075;

  switch (def.theme) {
    case 'dojo': {
      g.beginPath();
      g.arc(w * 0.5 + px * 0.3, h * 0.34, Math.min(w, h) * 0.18, 0, TAU);
      g.fill();
      for (const sx of [0.18, 0.82]) {
        const cx = w * sx + px;
        for (let tier = 0; tier < 3; tier++) {
          const tw = 90 - tier * 20;
          const ty = baseY - tier * 36;
          g.beginPath();
          g.moveTo(cx - tw, ty);
          g.lineTo(cx, ty - 26);
          g.lineTo(cx + tw, ty);
          g.closePath();
          g.fill();
        }
      }
      break;
    }
    case 'peaks': {
      g.beginPath();
      g.moveTo(-40, h);
      g.lineTo(w * 0.16 + px, baseY - 190);
      g.lineTo(w * 0.36 + px, baseY - 70);
      g.lineTo(w * 0.56 + px, baseY - 240);
      g.lineTo(w * 0.78 + px, baseY - 90);
      g.lineTo(w * 0.96 + px, baseY - 210);
      g.lineTo(w + 40, h);
      g.closePath();
      g.fill();
      break;
    }
    case 'towers': {
      for (let i = 0; i < 6; i++) {
        const tx = w * (0.08 + i * 0.18) + px;
        const th = 140 + ((i * 53) % 130);
        g.fillRect(tx - 24, baseY - th, 48, th + h * 0.3);
        g.beginPath();
        g.moveTo(tx - 30, baseY - th);
        g.lineTo(tx, baseY - th - 45);
        g.lineTo(tx + 30, baseY - th);
        g.closePath();
        g.fill();
      }
      break;
    }
    case 'spikes': {
      g.beginPath();
      g.moveTo(0, 0);
      for (let i = 0; i <= 10; i++) {
        const x = (w / 10) * i + px * 0.5;
        g.lineTo(x, i % 2 === 0 ? 28 : 115 + (i % 3) * 28);
      }
      g.lineTo(w, 0);
      g.closePath();
      g.fill();
      break;
    }
    case 'hall': {
      for (let i = 0; i < 5; i++) {
        const ax = w * (0.1 + i * 0.2) + px;
        g.fillRect(ax - 14, h * 0.15, 28, h * 0.85);
        g.beginPath();
        g.arc(ax + w * 0.1, h * 0.28, w * 0.1, PI, 0);
        g.lineWidth = 20;
        g.strokeStyle = def.accent;
        g.stroke();
      }
      break;
    }
    case 'mill': {
      for (const [gx, gy, gr, spd] of [
        [w * 0.22 + px, h * 0.35, 86, 0.008],
        [w * 0.78 + px, h * 0.42, 108, -0.006],
      ] as const) {
        g.save();
        g.translate(gx, gy);
        g.rotate(state.tick * spd);
        g.beginPath();
        g.arc(0, 0, gr, 0, TAU);
        g.fill();
        for (let t = 0; t < 10; t++) {
          const a = (t / 10) * TAU;
          g.fillRect(dcos(a) * gr - 10, dsin(a) * gr - 10, 20, 20);
        }
        g.restore();
      }
      break;
    }
    case 'keep': {
      g.beginPath();
      g.moveTo(0, h);
      const yTop = baseY - 120;
      for (let x = -40; x < w + 80; x += 56) {
        g.lineTo(x + px * 0.5, yTop);
        g.lineTo(x + 28 + px * 0.5, yTop);
        g.lineTo(x + 28 + px * 0.5, yTop + 26);
        g.lineTo(x + 56 + px * 0.5, yTop + 26);
      }
      g.lineTo(w + 80, h);
      g.closePath();
      g.fill();
      break;
    }
    case 'sky': {
      const drift = (state.tick * 0.25) % (w + 240);
      for (let i = 0; i < 5; i++) {
        const cx = ((i * 290 + drift) % (w + 240)) - 120;
        const cy = h * (0.16 + (i % 3) * 0.16);
        g.beginPath();
        g.arc(cx, cy, 38, 0, TAU);
        g.arc(cx + 34, cy - 10, 44, 0, TAU);
        g.arc(cx + 72, cy, 32, 0, TAU);
        g.fill();
      }
      break;
    }
  }
  g.restore();
}

function drawBlock(
  g: CanvasRenderingContext2D,
  rect: Rect,
  accent: string,
  crumble = false,
  crackLevel = 0,
): void {
  const [l, b, r, t] = rect;
  const w = r - l;
  const h = t - b;

  g.fillStyle = crumble ? '#3c3832' : INK;
  g.fillRect(l, -t, w, h);

  g.fillStyle = crumble ? '#78716c' : '#2e2b27';
  g.fillRect(l, -t, w, Math.min(0.14, h * 0.35));

  g.fillStyle = crumble ? GOLD : accent;
  g.globalAlpha = crumble ? 0.55 : 0.7;
  g.fillRect(l + 0.04, -t + 0.03, Math.max(0, w - 0.08), 0.055);
  g.globalAlpha = 1;

  if (!crumble && w > 2 && h > 0.6) {
    g.save();
    g.beginPath();
    g.rect(l, -t, w, h);
    g.clip();
    g.strokeStyle = 'rgba(246, 242, 232, 0.06)';
    g.lineWidth = 0.04;
    for (let x = l - h; x < r + h; x += 0.75) {
      g.beginPath();
      g.moveTo(x, -t);
      g.lineTo(x + h, -b);
      g.stroke();
    }
    g.restore();
  }

  if (crumble) {
    g.strokeStyle = PAPER;
    g.lineWidth = 0.04 + crackLevel * 0.025;
    g.beginPath();
    const cx = (l + r) / 2;
    const cy = -(b + t) / 2;
    g.moveTo(cx - w * 0.28, -t);
    g.lineTo(cx - w * 0.05, cy);
    g.lineTo(cx + w * 0.16, -b);
    if (crackLevel > 0.1) {
      g.moveTo(cx + w * 0.25, -t);
      g.lineTo(cx + w * 0.02, cy + h * 0.1);
      g.lineTo(cx - w * 0.18, -b);
    }
    g.stroke();

    g.strokeStyle = INK;
    g.lineWidth = 0.05;
    g.strokeRect(l, -t, w, h);
  }
}

function drawArena(
  g: CanvasRenderingContext2D,
  rc: RenderContext<StickState>,
  def: ArenaDef,
): void {
  const state = rc.state;
  const tick = rc.tick;

  const [vl, , vr] = def.view;
  const grad = g.createLinearGradient(0, -(def.killY + 3.2), 0, -def.killY);
  grad.addColorStop(0, 'rgba(214, 40, 40, 0)');
  grad.addColorStop(1, 'rgba(214, 40, 40, 0.18)');
  g.fillStyle = grad;
  g.fillRect(vl - 6, -(def.killY + 3.2), vr - vl + 12, 5);

  for (const mdef of def.movers) {
    const cx0 = (mdef.rect[0] + mdef.rect[2]) / 2;
    const cy0 = (mdef.rect[1] + mdef.rect[3]) / 2;
    g.save();
    g.strokeStyle = 'rgba(20, 20, 20, 0.22)';
    g.lineWidth = 0.07;
    g.setLineDash([0.24, 0.22]);
    g.beginPath();
    g.moveTo(cx0, -cy0);
    g.lineTo(cx0 + mdef.dx, -(cy0 + mdef.dy));
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = 'rgba(20, 20, 20, 0.3)';
    g.beginPath();
    g.arc(cx0, -cy0, 0.11, 0, TAU);
    g.arc(cx0 + mdef.dx, -(cy0 + mdef.dy), 0.11, 0, TAU);
    g.fill();
    g.restore();
  }

  for (const rect of def.blocks) drawBlock(g, rect, def.accent, false, 0);

  const elapsed = tick - state.arena.startTick;
  for (const mover of state.arena.movers) {
    const mdef = def.movers[mover.index];
    if (!mdef) continue;
    const off = moverOffset(mdef, elapsed);
    const rect: Rect = [
      mdef.rect[0] + off.x,
      mdef.rect[1] + off.y,
      mdef.rect[2] + off.x,
      mdef.rect[3] + off.y,
    ];
    drawBlock(g, rect, def.accent, false, 0);
    g.fillStyle = PAPER;
    const cy = -(rect[1] + rect[3]) / 2;
    g.beginPath();
    g.arc(rect[0] + 0.22, cy, 0.055, 0, TAU);
    g.arc(rect[2] - 0.22, cy, 0.055, 0, TAU);
    g.fill();
  }

  for (const crumble of state.arena.crumbles) {
    if (crumble.stage >= 3) continue;
    const rect = def.crumbles[crumble.index];
    if (!rect) continue;
    const hw = (rect[2] - rect[0]) / 2;
    const hh = (rect[3] - rect[1]) / 2;

    if (crumble.stage === 2) {
      const b = rc.world.getRigidBody(crumble.body);
      if (!b || !b.isEnabled()) continue;
      const p = b.translation();
      g.save();
      g.translate(p.x, -p.y);
      g.rotate(-b.rotation());
      drawBlock(g, [-hw, -hh, hw, hh], def.accent, true, 1);
      g.restore();
    } else {
      const sh = crumbleShake(state, crumble.index, tick);
      const jx = sh > 0 ? dsin(tick * 2.7 + crumble.index) * sh * 0.12 : 0;
      const jy = sh > 0 ? dcos(tick * 3.1 + crumble.index) * sh * 0.08 : 0;
      const shifted: Rect = [
        rect[0] + jx,
        rect[1] + jy,
        rect[2] + jx,
        rect[3] + jy,
      ];
      drawBlock(g, shifted, def.accent, true, sh);
    }
  }

  for (const pad of def.pads) {
    const pw = pad.r - pad.l;
    const cx = (pad.l + pad.r) / 2;
    const pulse = (1 + dsin(tick * 0.18)) * 0.5;
    g.fillStyle = '#d97706';
    g.strokeStyle = INK;
    g.lineWidth = 0.055;
    g.fillRect(pad.l, -(pad.y + 0.18), pw, 0.2);
    g.strokeRect(pad.l, -(pad.y + 0.18), pw, 0.2);

    const cy = -(pad.y + 0.35 + pulse * 0.22);
    g.strokeStyle = '#d97706';
    g.lineWidth = 0.065;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(cx - 0.3, cy + 0.14);
    g.lineTo(cx, cy);
    g.lineTo(cx + 0.3, cy + 0.14);
    g.stroke();
  }

  for (const spike of def.spikes) {
    const step = 0.45;
    const dir = spike.down ? 1 : -1;
    const h = 0.42;
    for (let x = spike.l; x < spike.r - 0.05; x += step) {
      const x2 = Math.min(x + step, spike.r);
      const mx = (x + x2) / 2;
      g.fillStyle = INK;
      g.beginPath();
      g.moveTo(x, -spike.y);
      g.lineTo(mx, -spike.y + dir * h);
      g.lineTo(x2, -spike.y);
      g.closePath();
      g.fill();

      g.fillStyle = BLOOD;
      g.beginPath();
      g.moveTo(mx - (x2 - x) * 0.2, -spike.y + dir * h * 0.58);
      g.lineTo(mx, -spike.y + dir * h);
      g.lineTo(mx + (x2 - x) * 0.2, -spike.y + dir * h * 0.58);
      g.closePath();
      g.fill();
    }
  }

  for (const saw of def.saws) {
    g.save();
    g.strokeStyle = 'rgba(20, 20, 20, 0.25)';
    g.lineWidth = 0.12;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(saw.x, -saw.y);
    g.lineTo(saw.x + saw.dx, -(saw.y + saw.dy));
    g.stroke();

    const p = sawPosition(saw, elapsed);
    g.translate(p.x, -p.y);
    g.rotate(tick * 0.24);

    const teeth = 14;
    g.fillStyle = '#d4d4d8';
    g.strokeStyle = INK;
    g.lineWidth = 0.055;
    g.beginPath();
    for (let i = 0; i < teeth * 2; i++) {
      const a = (i / (teeth * 2)) * TAU;
      const rad = i % 2 === 0 ? saw.r : saw.r * 0.78;
      const px = dcos(a) * rad;
      const py = dsin(a) * rad;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.closePath();
    g.fill();
    g.stroke();

    g.fillStyle = BLOOD;
    g.beginPath();
    g.arc(0, 0, saw.r * 0.34, 0, TAU);
    g.fill();
    g.stroke();

    g.fillStyle = PAPER;
    g.beginPath();
    g.arc(0, 0, saw.r * 0.12, 0, TAU);
    g.fill();
    g.restore();
  }

  for (const [wx, wy] of def.weaponSpawns) {
    g.save();
    g.strokeStyle = def.accent;
    g.globalAlpha = 0.24;
    g.lineWidth = 0.045;
    g.beginPath();
    g.moveTo(wx - 0.35, -(wy - 0.48));
    g.lineTo(wx + 0.35, -(wy - 0.48));
    g.stroke();
    g.restore();
  }
}

function drawItems(
  g: CanvasRenderingContext2D,
  items: readonly ItemState[],
  tick: number,
): void {
  for (const item of items) {
    if (item.dangerous) {
      g.save();
      g.strokeStyle = GOLD;
      g.globalAlpha = 0.45;
      g.lineWidth = 0.1;
      g.beginPath();
      g.arc(item.x, -item.y, 0.55, 0, TAU);
      g.stroke();
      g.restore();
    }
    const pulse = item.dangerous
      ? 0
      : (1 + dsin((tick - item.spawnTick) * 0.14)) * 0.5;
    drawWeaponShape(g, item.kind, item.x, item.y, item.angle, 0.95, pulse);
  }
}

function drawProjectiles(
  g: CanvasRenderingContext2D,
  projectiles: readonly ProjectileState[],
  tick: number,
): void {
  for (const p of projectiles) {
    const angle = datan2(p.vy, p.vx);
    g.save();
    if (p.kind === 'bullet') {
      const tailX = p.x - dcos(angle) * 0.85;
      const tailY = p.y - dsin(angle) * 0.85;
      g.lineCap = 'round';
      g.strokeStyle = INK;
      g.lineWidth = 0.14;
      g.beginPath();
      g.moveTo(tailX, -tailY);
      g.lineTo(p.x, -p.y);
      g.stroke();

      g.strokeStyle = GOLD;
      g.lineWidth = 0.08;
      g.beginPath();
      g.moveTo(tailX, -tailY);
      g.lineTo(p.x, -p.y);
      g.stroke();

      g.fillStyle = '#ffffff';
      g.beginPath();
      g.arc(p.x, -p.y, 0.075, 0, TAU);
      g.fill();
    } else {
      g.translate(p.x, -p.y);
      g.rotate(-angle + (tick - p.born) * 0.12);
      g.fillStyle = '#e5e7eb';
      g.strokeStyle = INK;
      g.lineWidth = 0.045;
      g.beginPath();
      g.moveTo(-0.22, -0.06);
      g.lineTo(0.28, 0);
      g.lineTo(-0.22, 0.06);
      g.closePath();
      g.fill();
      g.stroke();
    }
    g.restore();
  }
}

function drawEffects(
  g: CanvasRenderingContext2D,
  effects: readonly Effect[],
  tick: number,
): void {
  for (const e of effects) {
    const age = tick - e.tick;
    if (age < 0 || age > e.life) continue;
    const t = age / Math.max(1, e.life);
    const inv = 1 - t;

    g.save();
    switch (e.kind) {
      case 'slash': {
        g.translate(e.x, -e.y);
        const span = Math.abs(e.extra) || 1.2;
        const a0 = -e.angle - span * 0.5;
        const a1 = -e.angle + span * 0.5;
        g.globalAlpha = inv * 0.9;
        g.strokeStyle = INK;
        g.lineWidth = 0.24 * inv + 0.05;
        g.lineCap = 'round';
        g.beginPath();
        g.arc(0, 0, e.size, a0, a1);
        g.stroke();

        g.strokeStyle = e.color;
        g.lineWidth = 0.14 * inv + 0.03;
        g.beginPath();
        g.arc(0, 0, e.size, a0, a1);
        g.stroke();
        break;
      }
      case 'spark': {
        g.globalAlpha = inv;
        g.strokeStyle = e.color;
        g.lineWidth = 0.055 * inv + 0.02;
        g.lineCap = 'round';
        const dist = 0.15 + t * e.size * 1.1;
        const len = 0.24 * inv;
        for (let i = 0; i < 4; i++) {
          const a = e.angle + (i - 1.5) * 0.55;
          const x1 = e.x + dcos(a) * dist;
          const y1 = e.y + dsin(a) * dist;
          const x2 = e.x + dcos(a) * (dist + len);
          const y2 = e.y + dsin(a) * (dist + len);
          g.beginPath();
          g.moveTo(x1, -y1);
          g.lineTo(x2, -y2);
          g.stroke();
        }
        break;
      }
      case 'burst': {
        g.translate(e.x, -e.y);
        g.globalAlpha = inv;
        const spikes = 9;
        const outer = e.size * (0.4 + t * 0.85);
        const inner = outer * 0.45;
        g.fillStyle = e.color;
        g.strokeStyle = INK;
        g.lineWidth = 0.05;
        g.beginPath();
        for (let i = 0; i < spikes * 2; i++) {
          const a = (i / (spikes * 2)) * TAU + e.angle;
          const r = i % 2 === 0 ? outer : inner;
          const px = dcos(a) * r;
          const py = dsin(a) * r;
          if (i === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.closePath();
        g.fill();
        g.stroke();
        break;
      }
      case 'dust': {
        g.globalAlpha = inv * 0.6;
        g.fillStyle = e.color;
        for (let i = -1; i <= 1; i++) {
          const dx = (e.extra * 0.5 + i * 0.35) * t * e.size;
          const dy = t * 0.45 * e.size + Math.abs(i) * 0.06;
          const r = (0.12 + t * 0.16) * e.size * inv;
          g.beginPath();
          g.arc(e.x + dx, -(e.y + dy), Math.max(0.02, r), 0, TAU);
          g.fill();
        }
        break;
      }
      case 'ring': {
        g.globalAlpha = inv * 0.85;
        g.strokeStyle = e.color;
        g.lineWidth = 0.09 * inv + 0.02;
        const r = 0.2 + t * e.size;
        g.beginPath();
        g.arc(e.x, -e.y, r, 0, TAU);
        g.stroke();
        break;
      }
      case 'text': {
        const rise = t * 0.9;
        const pop = t < 0.15 ? 0.7 + (t / 0.15) * 0.45 : 1.15 - t * 0.15;
        g.globalAlpha = clamp(inv * 1.4, 0, 1);
        g.translate(e.x, -(e.y + rise));
        g.scale(pop, pop);
        const px = 0.55 * e.size;
        g.font = `900 ${px}px system-ui, -apple-system, sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.lineJoin = 'round';
        g.lineWidth = 0.12 * e.size;
        g.strokeStyle = PAPER;
        g.strokeText(e.text, 0, 0);
        g.lineWidth = 0.05 * e.size;
        g.strokeStyle = INK;
        g.strokeText(e.text, 0, 0);
        g.fillStyle = e.color;
        g.fillText(e.text, 0, 0);
        break;
      }
      case 'ink': {
        g.globalAlpha = inv * 0.85;
        g.fillStyle = e.color;
        for (let i = 0; i < 6; i++) {
          const a = e.angle + (i - 2.5) * 0.45;
          const dist = (0.2 + ((i * 37) % 10) * 0.08) * t * e.size * 2;
          const r = (0.06 + (i % 3) * 0.035) * inv;
          g.beginPath();
          g.arc(
            e.x + dcos(a) * dist,
            -(e.y + dsin(a) * dist - t * t * 0.7),
            r,
            0,
            TAU,
          );
          g.fill();
        }
        break;
      }
      case 'stuck': {
        g.globalAlpha = clamp(inv * 2, 0, 1);
        g.translate(e.x, -e.y);
        g.rotate(-e.angle);
        g.fillStyle = '#e5e7eb';
        g.strokeStyle = INK;
        g.lineWidth = 0.04;
        g.beginPath();
        g.moveTo(-0.28, -0.055);
        g.lineTo(0.18, 0);
        g.lineTo(-0.28, 0.055);
        g.closePath();
        g.fill();
        g.stroke();
        break;
      }
      case 'drop': {
        g.globalAlpha = inv * 0.55;
        g.strokeStyle = e.color;
        g.lineWidth = 0.06;
        g.setLineDash([0.3, 0.25]);
        g.beginPath();
        g.moveTo(e.x, -e.y);
        g.lineTo(e.x, -(e.y - 12));
        g.stroke();
        g.setLineDash([]);
        break;
      }
      case 'speed': {
        g.globalAlpha = inv * 0.75;
        g.strokeStyle = e.color;
        g.lineWidth = 0.055;
        g.lineCap = 'round';
        const dx = dcos(e.angle) * e.size * 0.8;
        const dy = dsin(e.angle) * e.size * 0.8;
        g.beginPath();
        g.moveTo(e.x - dx, -(e.y - dy));
        g.lineTo(e.x + dx, -(e.y + dy));
        g.stroke();
        break;
      }
    }
    g.restore();
  }
}

export function renderStickfight(rc: RenderContext<StickState>): void {
  const { context: g, width, height, state, world, tick } = rc;
  const def = arenaDef(state);

  drawBackdrop(g, def, state, width, height);

  const cam = state.cam;
  const scale = Math.min(width / Math.max(1, cam.w), height / Math.max(1, cam.h));
  const shakeMag = cam.shake * 0.45;
  const sx =
    shakeMag > 0
      ? (dsin(tick * 2.1) * 0.7 + cam.shakeX * 0.5) * shakeMag
      : 0;
  const sy =
    shakeMag > 0
      ? (dcos(tick * 2.7) * 0.7 + cam.shakeY * 0.5) * shakeMag
      : 0;

  g.save();
  g.translate(width / 2, height / 2);
  g.scale(scale, scale);
  g.translate(-(cam.x + sx), cam.y + sy);

  drawArena(g, rc, def);
  drawItems(g, state.items, tick);
  drawProjectiles(g, state.projectiles, tick);

  for (const f of state.fighters) {
    if (f.active && !f.alive) drawFighter(g, world, f, tick);
  }
  for (const f of state.fighters) {
    if (f.active && f.alive) drawFighter(g, world, f, tick);
  }

  drawEffects(g, state.effects, tick);

  g.restore();
}
