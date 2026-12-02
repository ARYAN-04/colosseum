import { arenaDef } from './arenas';
import type { StickState } from './types';

/** Frames every living fighter, clamped to the arena's camera region. */
export function updateCamera(state: StickState, snap: boolean): void {
  const def = arenaDef(state);
  const [vl, vb, vr, vt] = def.view;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const f of state.fighters) {
    if (!f.active) continue;
    if (!f.alive && state.tick - f.deathTick > 50) continue;
    if (f.y < def.killY - 2) continue;
    minX = Math.min(minX, f.x);
    maxX = Math.max(maxX, f.x);
    minY = Math.min(minY, f.y);
    maxY = Math.max(maxY, f.y);
  }
  let tx: number;
  let ty: number;
  let tw: number;
  let th: number;
  if (minX === Infinity || state.phase === 'empty') {
    tx = (vl + vr) / 2;
    ty = (vb + vt) / 2;
    tw = vr - vl;
    th = vt - vb;
  } else {
    tw = Math.max(16, maxX - minX + 9);
    th = Math.max(10, maxY - minY + 7);
    tw = Math.min(tw, vr - vl);
    th = Math.min(th, vt - vb);
    tx = (minX + maxX) / 2;
    ty = (minY + maxY) / 2 + 0.8;
    tx = Math.min(Math.max(tx, vl + tw / 2), vr - tw / 2);
    ty = Math.min(Math.max(ty, vb + th / 2), vt - th / 2);
  }
  const cam = state.cam;
  const k = snap ? 1 : 0.075;
  cam.x += (tx - cam.x) * k;
  cam.y += (ty - cam.y) * k;
  cam.w += (tw - cam.w) * k;
  cam.h += (th - cam.h) * k;
  cam.shake *= 0.86;
  if (cam.shake < 0.01) cam.shake = 0;
}
