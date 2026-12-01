import type { RenderContext } from '@colosseum/sandbox';
import { clamp, dcos, dsin, TAU } from '@colosseum/sandbox';
import type { RigidBody } from '@dimforge/rapier2d-deterministic-compat';
import { ARENA, BODY } from './constants';
import type { FighterState, StickState } from './types';

const COLORS = [
  { stroke: '#e63946', glow: 'rgba(230, 57, 70, 0.2)', name: 'P1' },
  { stroke: '#1d4ed8', glow: 'rgba(29, 78, 216, 0.2)', name: 'P2' },
  { stroke: '#15803d', glow: 'rgba(21, 128, 61, 0.2)', name: 'P3' },
  { stroke: '#d97706', glow: 'rgba(217, 119, 6, 0.2)', name: 'P4' },
  { stroke: '#7c3aed', glow: 'rgba(124, 58, 237, 0.2)', name: 'P5' },
  { stroke: '#0f766e', glow: 'rgba(15, 118, 110, 0.2)', name: 'P6' },
  { stroke: '#be185d', glow: 'rgba(190, 24, 93, 0.2)', name: 'P7' },
  { stroke: '#4338ca', glow: 'rgba(67, 56, 202, 0.2)', name: 'P8' },
];

export function seatPalette(seat: number): {
  stroke: string;
  glow: string;
  name: string;
} {
  return COLORS[Math.abs(seat) % COLORS.length]!;
}

interface Camera {
  scale: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

function toScreen(camera: Camera, x: number, y: number): { x: number; y: number } {
  return {
    x: camera.width / 2 + x * camera.scale,
    y: camera.height / 2 - (y - ARENA.viewCenterY) * camera.scale,
  };
}

function axis(body: RigidBody): { x: number; y: number } {
  const angle = body.rotation();
  return { x: -dsin(angle), y: dcos(angle) };
}

function drawBackground(context: CanvasRenderingContext2D, camera: Camera): void {
  const sky = context.createLinearGradient(0, 0, 0, camera.height);
  sky.addColorStop(0, '#0b1020');
  sky.addColorStop(0.65, '#141d33');
  sky.addColorStop(1, '#1b2740');
  context.fillStyle = sky;
  context.fillRect(0, 0, camera.width, camera.height);

  context.save();
  context.globalAlpha = 0.55;
  context.fillStyle = '#223052';
  const moon = toScreen(camera, 7.5, 9.6);
  context.beginPath();
  context.arc(moon.x, moon.y, 0.9 * camera.scale, 0, TAU);
  context.fill();
  context.restore();

  context.save();
  context.strokeStyle = 'rgba(94, 231, 255, 0.08)';
  context.lineWidth = 1;
  for (let i = 0; i < 6; i++) {
    const y = camera.height * (0.2 + i * 0.1);
    context.beginPath();
    context.moveTo(0, y);
    context.lineTo(camera.width, y);
    context.stroke();
  }
  context.restore();
}

function drawArena(context: CanvasRenderingContext2D, camera: Camera): void {
  const groundTop = toScreen(camera, 0, 0);
  const left = toScreen(camera, -ARENA.groundHalfWidth, 0);
  const right = toScreen(camera, ARENA.groundHalfWidth, 0);

  context.fillStyle = '#0e1524';
  context.fillRect(left.x, groundTop.y, right.x - left.x, camera.height - groundTop.y);
  context.fillStyle = '#1d2b45';
  context.fillRect(left.x, groundTop.y, right.x - left.x, 0.12 * camera.scale);
  context.strokeStyle = 'rgba(94, 231, 255, 0.35)';
  context.lineWidth = 2;
  context.beginPath();
  context.moveTo(left.x, groundTop.y);
  context.lineTo(right.x, groundTop.y);
  context.stroke();

  for (const direction of [-1, 1]) {
    const inner = toScreen(
      camera,
      direction * (ARENA.groundHalfWidth - ARENA.wallHalfWidth * 2),
      0,
    );
    const outer = toScreen(
      camera,
      direction * ARENA.groundHalfWidth,
      0,
    );
    const top = toScreen(
      camera,
      direction * (ARENA.groundHalfWidth - ARENA.wallHalfWidth),
      ARENA.wallHeight,
    );
    const x = Math.min(inner.x, outer.x);
    context.fillStyle = '#111b2e';
    context.fillRect(x, top.y, Math.abs(outer.x - inner.x), groundTop.y - top.y);
    context.strokeStyle = 'rgba(94, 231, 255, 0.25)';
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(inner.x, groundTop.y);
    context.lineTo(inner.x, top.y);
    context.stroke();
  }

  for (const platform of ARENA.platforms) {
    const topLeft = toScreen(
      camera,
      platform.x - platform.halfWidth,
      platform.y,
    );
    const topRight = toScreen(
      camera,
      platform.x + platform.halfWidth,
      platform.y,
    );
    const bottom = toScreen(
      camera,
      platform.x - platform.halfWidth,
      platform.y - platform.halfHeight * 2,
    );
    context.fillStyle = '#16213a';
    context.fillRect(
      topLeft.x,
      topLeft.y,
      topRight.x - topLeft.x,
      bottom.y - topLeft.y,
    );
    context.strokeStyle = 'rgba(94, 231, 255, 0.3)';
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(topLeft.x, topLeft.y);
    context.lineTo(topRight.x, topRight.y);
    context.stroke();
  }
}

function drawFighter(
  context: CanvasRenderingContext2D,
  camera: Camera,
  world: RenderContext<StickState>['world'],
  fighter: FighterState,
  tick: number,
): void {
  const body = world.getRigidBody(fighter.rig.torso);
  if (!body) return;
  const palette = seatPalette(fighter.seat);
  const torsoPoint = body.translation();
  const up = axis(body);
  const torsoBottom = {
    x: torsoPoint.x - up.x * BODY.torsoHalfHeight,
    y: torsoPoint.y - up.y * BODY.torsoHalfHeight,
  };
  const torsoTop = {
    x: torsoPoint.x + up.x * BODY.torsoHalfHeight,
    y: torsoPoint.y + up.y * BODY.torsoHalfHeight,
  };
  const torsoBottomScreen = toScreen(camera, torsoBottom.x, torsoBottom.y);
  const torsoTopScreen = toScreen(camera, torsoTop.x, torsoTop.y);

  const shadow = toScreen(camera, torsoPoint.x, 0.03);
  context.save();
  context.globalAlpha = 0.28;
  context.fillStyle = '#000';
  context.beginPath();
  context.ellipse(
    shadow.x,
    shadow.y,
    0.42 * camera.scale,
    0.12 * camera.scale,
    0,
    0,
    TAU,
  );
  context.fill();
  context.restore();

  const velocity = body.linvel();
  const walk = clamp(velocity.x / 4.8, -1, 1);
  const stride = fighter.grounded ? dsin(tick * 0.32) * 0.09 * walk : 0;
  const legDrop = fighter.grounded ? 0.55 : 0.42;
  context.strokeStyle = palette.stroke;
  context.lineWidth = Math.max(2, 0.045 * camera.scale);
  context.lineCap = 'round';
  context.beginPath();
  const leftFoot = toScreen(
    camera,
    torsoBottom.x - 0.13 + stride,
    torsoBottom.y - legDrop,
  );
  const rightFoot = toScreen(
    camera,
    torsoBottom.x + 0.13 - stride,
    torsoBottom.y - legDrop,
  );
  context.moveTo(torsoBottomScreen.x, torsoBottomScreen.y);
  context.lineTo(leftFoot.x, leftFoot.y);
  context.moveTo(torsoBottomScreen.x, torsoBottomScreen.y);
  context.lineTo(rightFoot.x, rightFoot.y);
  context.stroke();

  context.strokeStyle = palette.stroke;
  context.lineWidth = Math.max(3, BODY.torsoHalfWidth * 2.2 * camera.scale);
  context.beginPath();
  context.moveTo(torsoBottomScreen.x, torsoBottomScreen.y);
  context.lineTo(torsoTopScreen.x, torsoTopScreen.y);
  context.stroke();

  for (const armHandle of [
    fighter.rig.upperBack,
    fighter.rig.foreBack,
    fighter.rig.upperFront,
    fighter.rig.foreFront,
  ]) {
    const arm = world.getRigidBody(armHandle);
    if (!arm) continue;
    const point = arm.translation();
    const dir = axis(arm);
    const a = toScreen(
      camera,
      point.x - dir.x * BODY.armHalfHeight,
      point.y - dir.y * BODY.armHalfHeight,
    );
    const b = toScreen(
      camera,
      point.x + dir.x * BODY.armHalfHeight,
      point.y + dir.y * BODY.armHalfHeight,
    );
    context.lineWidth = Math.max(2, BODY.armRadius * 2 * camera.scale);
    context.beginPath();
    context.moveTo(a.x, a.y);
    context.lineTo(b.x, b.y);
    context.stroke();
  }

  const head = world.getRigidBody(fighter.rig.head);
  if (head) {
    const point = head.translation();
    const screen = toScreen(camera, point.x, point.y);
    context.fillStyle = palette.stroke;
    context.beginPath();
    context.arc(screen.x, screen.y, BODY.headRadius * camera.scale, 0, TAU);
    context.fill();
    context.fillStyle = '#0b1020';
    const eye = toScreen(
      camera,
      point.x + fighter.side * 0.07,
      point.y + 0.02,
    );
    context.beginPath();
    context.arc(eye.x, eye.y, 0.03 * camera.scale, 0, TAU);
    context.fill();
  }

  const sword = world.getRigidBody(fighter.rig.sword);
  if (sword) {
    const point = sword.translation();
    const dir = axis(sword);
    const hilt = toScreen(
      camera,
      point.x - dir.x * BODY.swordHalfHeight,
      point.y - dir.y * BODY.swordHalfHeight,
    );
    const tip = toScreen(
      camera,
      point.x + dir.x * BODY.swordHalfHeight,
      point.y + dir.y * BODY.swordHalfHeight,
    );
    const attacking =
      tick >= fighter.attackStart && tick < fighter.attackUntil;
    context.save();
    if (attacking) {
      context.shadowColor = palette.stroke;
      context.shadowBlur = 14;
    }
    context.strokeStyle = attacking ? '#ffffff' : '#c8d6f0';
    context.lineWidth = Math.max(2, BODY.swordRadius * 2.6 * camera.scale);
    context.beginPath();
    context.moveTo(hilt.x, hilt.y);
    context.lineTo(tip.x, tip.y);
    context.stroke();
    context.restore();

    const guard = toScreen(
      camera,
      point.x - dir.x * (BODY.swordHalfHeight - 0.07),
      point.y - dir.y * (BODY.swordHalfHeight - 0.07),
    );
    context.strokeStyle = palette.stroke;
    context.lineWidth = Math.max(2, 0.035 * camera.scale);
    context.beginPath();
    context.moveTo(guard.x - dir.y * 0.09 * camera.scale, guard.y + dir.x * 0.09 * camera.scale);
    context.lineTo(guard.x + dir.y * 0.09 * camera.scale, guard.y - dir.x * 0.09 * camera.scale);
    context.stroke();
  }

  if (fighter.guard) {
    context.save();
    context.globalAlpha = 0.35;
    context.strokeStyle = palette.stroke;
    context.lineWidth = Math.max(2, 0.03 * camera.scale);
    context.beginPath();
    context.arc(
      torsoTopScreen.x,
      torsoTopScreen.y,
      0.22 * camera.scale,
      0,
      TAU,
    );
    context.stroke();
    context.restore();
  }
}

function drawEffects(
  context: CanvasRenderingContext2D,
  camera: Camera,
  state: StickState,
  tick: number,
): void {
  for (const effect of state.effects) {
    const age = tick - effect.tick;
    if (age < 0 || age > 28) continue;
    const screen = toScreen(camera, effect.x, effect.y);
    const progress = age / 28;
    const radius = (0.12 + progress * 0.9) * camera.scale;
    context.save();
    context.globalAlpha = 1 - progress;
    context.lineWidth = Math.max(1, (1 - progress) * 4);
    if (effect.kind === 'hit') {
      context.strokeStyle = '#ffe8a3';
    } else if (effect.kind === 'ko') {
      context.strokeStyle = '#ff5e6e';
    } else {
      context.strokeStyle = '#7dffb0';
    }
    context.beginPath();
    context.arc(screen.x, screen.y, radius, 0, TAU);
    context.stroke();
    context.restore();
  }
}

export function renderStickfight(ctx: RenderContext<StickState>): void {
  const { context, width, height } = ctx;
  const scale = Math.min(
    width / ARENA.viewWidth,
    height / ARENA.viewHeight,
  );
  const camera: Camera = { scale, x: 0, y: 0, width, height };

  drawBackground(context, camera);
  drawArena(context, camera);
  drawEffects(context, camera, ctx.state, ctx.tick);

  for (const fighter of ctx.state.fighters) {
    if (!fighter.alive) continue;
    drawFighter(context, camera, ctx.world, fighter, ctx.tick);
  }

  if (ctx.state.winner >= 0) {
    const palette = seatPalette(ctx.state.winner);
    context.save();
    context.fillStyle = palette.glow;
    context.fillRect(0, 0, width, height);
    context.restore();
  }
}
