import type { RapierApi } from '@colosseum/sandbox';
import { HALF_PI } from '@colosseum/sandbox';
import type {
  ColliderDesc,
  RigidBody,
  UnitImpulseJoint,
  World,
} from '@dimforge/rapier2d-deterministic-compat';

export interface PhysicsContext {
  readonly rapier: RapierApi;
  readonly world: World;
}
import {
  ARENA,
  BODY,
  MOTOR,
  sideOf,
  spawnXOf,
  SPAWN,
} from './constants';
import type { FighterState, JointHandles, RigHandles } from './types';

const GROUP_WORLD = 0b0001;
const GROUP_LIMB = 0b0010;
const GROUP_SWORD = 0b0100;
const GROUP_TORSO = 0b1000;

/** Unbounded seats: torsos push against other torsos, world, and swords. */
export function torsoGroups(_seat: number): number {
  return ((GROUP_TORSO << 16) | GROUP_WORLD | GROUP_TORSO | GROUP_SWORD) >>> 0;
}

/** Limbs and head collide with world and swords without snagging on torsos. */
export function fighterGroups(_seat: number): number {
  return ((GROUP_LIMB << 16) | GROUP_WORLD | GROUP_SWORD) >>> 0;
}

/**
 * The sword detects hits on any fighter (self-hits are filtered by rig handles)
 * and ignores terrain so blades never snag on floors or walls.
 */
export function swordGroups(_seat: number): number {
  return ((GROUP_SWORD << 16) | GROUP_LIMB | GROUP_TORSO) >>> 0;
}

export const WORLD_GROUPS =
  ((GROUP_WORLD << 16) | GROUP_LIMB | GROUP_TORSO) >>> 0;

interface Pose {
  x: number;
  y: number;
  angle: number;
}

interface FighterPose {
  torso: Pose;
  head: Pose;
  upperBack: Pose;
  foreBack: Pose;
  upperFront: Pose;
  foreFront: Pose;
  sword: Pose;
}

export function fighterPose(seat: number, spawnX: number = SPAWN.x): FighterPose {
  const side = sideOf(seat);
  const lane = Math.floor(seat / 2);
  const offset = (lane % 4) * 1.15;
  const x = spawnXOf(seat, Math.max(0.5, spawnX - offset));
  const shoulderY = SPAWN.y + BODY.shoulderOffsetY;
  const upperY = shoulderY - BODY.armHalfHeight;
  const foreY = shoulderY - BODY.armHalfHeight * 3;
  const handY = shoulderY - BODY.armHalfHeight * 4;
  const backX = x + side * BODY.shoulderBackX;
  const frontX = x + side * BODY.shoulderFrontX;
  return {
    torso: { x, y: SPAWN.y, angle: 0 },
    head: {
      x,
      y: SPAWN.y + BODY.headOffsetY + BODY.headRadius - 0.01,
      angle: 0,
    },
    upperBack: { x: backX, y: upperY, angle: 0 },
    foreBack: { x: backX, y: foreY, angle: 0 },
    upperFront: { x: frontX, y: upperY, angle: 0 },
    foreFront: { x: frontX, y: foreY, angle: 0 },
    sword: {
      x: frontX + side * BODY.swordHalfHeight,
      y: handY,
      angle: -side * HALF_PI,
    },
  };
}

function attach(
  ctx: PhysicsContext,
  body: RigidBody,
  desc: ColliderDesc,
  seat: number,
  groups = fighterGroups(seat),
): number {
  return ctx.world.createCollider(desc.setCollisionGroups(groups), body)
    .handle as number;
}

function joint(
  ctx: PhysicsContext,
  parent: RigidBody,
  child: RigidBody,
  anchorParent: { x: number; y: number },
  anchorChild: { x: number; y: number },
  limits: readonly [number, number],
  stiffness: number,
  damping: number,
  target = 0,
): number {
  const data = ctx.rapier.JointData.revolute(anchorParent, anchorChild);
  data.limitsEnabled = true;
  data.limits = [limits[0], limits[1]];
  const created = ctx.world.createImpulseJoint(
    data,
    parent,
    child,
    true,
  ) as UnitImpulseJoint;
  created.setLimits(limits[0], limits[1]);
  created.configureMotorPosition(target, stiffness, damping);
  return created.handle as number;
}

function dynamic(
  ctx: PhysicsContext,
  pose: Pose,
  linearDamping: number,
  angularDamping: number,
  gravityScale = 1,
  ccd = false,
): RigidBody {
  const desc = ctx.rapier.RigidBodyDesc.dynamic()
    .setTranslation(pose.x, pose.y)
    .setRotation(pose.angle)
    .setLinearDamping(linearDamping)
    .setAngularDamping(angularDamping)
    .setGravityScale(gravityScale)
    .setCcdEnabled(ccd)
    .setCanSleep(false);
  return ctx.world.createRigidBody(desc);
}

export function createArena(ctx: PhysicsContext): void {
  const ground = ctx.world.createRigidBody(
    ctx.rapier.RigidBodyDesc.fixed().setTranslation(0, -ARENA.groundHalfHeight),
  );
  ctx.world.createCollider(
    ctx.rapier.ColliderDesc.cuboid(
      ARENA.groundHalfWidth,
      ARENA.groundHalfHeight,
    )
      .setFriction(0.7)
      .setCollisionGroups(WORLD_GROUPS),
    ground,
  );

  for (const direction of [-1, 1]) {
    const wall = ctx.world.createRigidBody(
      ctx.rapier.RigidBodyDesc.fixed().setTranslation(
        direction *
          (ARENA.groundHalfWidth -
            ARENA.wallHalfWidth * 2 +
            ARENA.wallPhysicsHalfWidth),
        ARENA.wallHeight / 2,
      ),
    );
    ctx.world.createCollider(
      ctx.rapier.ColliderDesc.cuboid(
        ARENA.wallPhysicsHalfWidth,
        ARENA.wallHeight / 2,
      )
        .setFriction(0.3)
        .setCollisionGroups(WORLD_GROUPS),
      wall,
    );
  }

  for (const platform of ARENA.platforms) {
    const body = ctx.world.createRigidBody(
      ctx.rapier.RigidBodyDesc.fixed().setTranslation(
        platform.x,
        platform.y - platform.halfHeight,
      ),
    );
    ctx.world.createCollider(
      ctx.rapier.ColliderDesc.cuboid(platform.halfWidth, platform.halfHeight)
        .setFriction(0.7)
        .setCollisionGroups(WORLD_GROUPS),
      body,
    );
  }
}

export function createFighter(
  ctx: PhysicsContext,
  seat: number,
  spawnX: number = SPAWN.x,
  kind: 'human' | 'bot' = 'human',
  label = `P${seat + 1}`,
): FighterState {
  const pose = fighterPose(seat, spawnX);
  const side = sideOf(seat);

  const torso = dynamic(ctx, pose.torso, 0.05, 1.6, 1, true);
  const head = dynamic(ctx, pose.head, 0.1, 2.2, 0.25);
  const upperBack = dynamic(ctx, pose.upperBack, 0.1, 1.2, 0.35);
  const foreBack = dynamic(ctx, pose.foreBack, 0.1, 1.2, 0.35);
  const upperFront = dynamic(ctx, pose.upperFront, 0.1, 1.2, 0.35);
  const foreFront = dynamic(ctx, pose.foreFront, 0.1, 1.2, 0.35);
  const sword = dynamic(ctx, pose.sword, 0.05, 0.8, 0.2, true);

  attach(
    ctx,
    torso,
    ctx.rapier.ColliderDesc.cuboid(BODY.torsoHalfWidth, BODY.torsoHalfHeight)
      .setDensity(5)
      .setFriction(0.55)
      .setRestitution(0.02),
    seat,
    torsoGroups(seat),
  );

  // Rigid stick legs are part of the torso body: they keep the figure at
  // standing height and give it a stable two-point stance without requiring
  // motorised walking. The renderer draws the same geometry.
  for (const legX of [-BODY.legOffsetX, BODY.legOffsetX]) {
    attach(
      ctx,
      torso,
      ctx.rapier.ColliderDesc.capsule(BODY.legHalfHeight, BODY.legRadius)
        .setTranslation(legX, BODY.legCenterY)
        .setDensity(2)
        .setFriction(0.7),
      seat,
    );
    attach(
      ctx,
      torso,
      ctx.rapier.ColliderDesc.cuboid(BODY.footHalfWidth, BODY.footHalfHeight)
        .setTranslation(legX, BODY.footCenterY)
        .setDensity(3)
        .setFriction(0.8),
      seat,
    );
  }

  const headCollider = attach(
    ctx,
    head,
    ctx.rapier.ColliderDesc.ball(BODY.headRadius)
      .setDensity(4)
      .setFriction(0.4)
      .setRestitution(0.15),
    seat,
  );

  for (const arm of [upperBack, foreBack, upperFront, foreFront]) {
    attach(
      ctx,
      arm,
      ctx.rapier.ColliderDesc.capsule(BODY.armHalfHeight, BODY.armRadius)
        .setDensity(2)
        .setFriction(0.4)
        .setRestitution(0.05),
      seat,
    );
  }

  const swordCollider = attach(
    ctx,
    sword,
    ctx.rapier.ColliderDesc.capsule(BODY.swordHalfHeight, BODY.swordRadius)
      .setDensity(1.5)
      .setFriction(0.25)
      .setRestitution(0.1)
      .setSensor(true)
      .setActiveEvents(ctx.rapier.ActiveEvents.COLLISION_EVENTS),
    seat,
    swordGroups(seat),
  );

  const joints: JointHandles = {
    neck: joint(
      ctx,
      torso,
      head,
      { x: 0, y: BODY.headOffsetY },
      { x: 0, y: -BODY.headRadius },
      [-0.45, 0.45],
      MOTOR.neck.stiffness,
      MOTOR.neck.damping,
      MOTOR.neck.pose,
    ),
    shoulderBack: joint(
      ctx,
      torso,
      upperBack,
      { x: side * BODY.shoulderBackX, y: BODY.shoulderOffsetY },
      { x: 0, y: BODY.jointHalfLength },
      [-2.4, 2.4],
      MOTOR.shoulder.stiffness,
      MOTOR.shoulder.damping,
      MOTOR.shoulder.pose,
    ),
    elbowBack: joint(
      ctx,
      upperBack,
      foreBack,
      { x: 0, y: -BODY.jointHalfLength },
      { x: 0, y: BODY.jointHalfLength },
      [-2.4, 2.4],
      MOTOR.elbow.stiffness,
      MOTOR.elbow.damping,
      MOTOR.elbow.pose,
    ),
    shoulderFront: joint(
      ctx,
      torso,
      upperFront,
      { x: side * BODY.shoulderFrontX, y: BODY.shoulderOffsetY },
      { x: 0, y: BODY.jointHalfLength },
      [-2.4, 2.4],
      MOTOR.shoulder.stiffness,
      MOTOR.shoulder.damping,
      MOTOR.shoulder.pose,
    ),
    elbowFront: joint(
      ctx,
      upperFront,
      foreFront,
      { x: 0, y: -BODY.jointHalfLength },
      { x: 0, y: BODY.jointHalfLength },
      [-2.4, 2.4],
      MOTOR.elbow.stiffness,
      MOTOR.elbow.damping,
      MOTOR.elbow.pose,
    ),
    wrist: joint(
      ctx,
      foreFront,
      sword,
      { x: 0, y: -BODY.jointHalfLength },
      { x: 0, y: -BODY.swordHalfHeight },
      [-2.4, 2.4],
      MOTOR.wrist.stiffness,
      MOTOR.wrist.damping,
      -side * MOTOR.wrist.pose,
    ),
  };

  const rig: RigHandles = {
    torso: torso.handle as number,
    head: head.handle as number,
    upperBack: upperBack.handle as number,
    foreBack: foreBack.handle as number,
    upperFront: upperFront.handle as number,
    foreFront: foreFront.handle as number,
    sword: sword.handle as number,
  };

  return {
    seat,
    kind,
    label,
    side,
    alive: true,
    health: 100,
    kills: 0,
    deaths: 0,
    grounded: false,
    prevButtons: 0,
    attackStart: -1,
    attackUntil: -1,
    cooldownUntil: -1,
    stunUntil: -1,
    guard: false,
    lastSwingId: -1,
    hitBySwing: -1,
    respawnAt: -1,
    rig,
    joints,
    swordCollider,
    headCollider,
  };
}

const BODY_KEYS: (keyof RigHandles)[] = [
  'torso',
  'head',
  'upperBack',
  'foreBack',
  'upperFront',
  'foreFront',
  'sword',
];

export function resetFighter(
  world: World,
  fighter: FighterState,
  spawnX: number = SPAWN.x,
): void {
  const pose = fighterPose(fighter.seat, spawnX);
  const positions: Record<keyof RigHandles, Pose> = {
    torso: pose.torso,
    head: pose.head,
    upperBack: pose.upperBack,
    foreBack: pose.foreBack,
    upperFront: pose.upperFront,
    foreFront: pose.foreFront,
    sword: pose.sword,
  };
  for (const key of BODY_KEYS) {
    const body = world.getRigidBody(fighter.rig[key]);
    if (!body) continue;
    const target = positions[key];
    body.setEnabled(true);
    body.setTranslation({ x: target.x, y: target.y }, true);
    body.setRotation(target.angle, true);
    body.setLinvel({ x: 0, y: 0 }, true);
    body.setAngvel(0, true);
  }
  fighter.health = 100;
  fighter.alive = true;
  fighter.grounded = false;
  fighter.prevButtons = 0;
  fighter.attackStart = -1;
  fighter.attackUntil = -1;
  fighter.cooldownUntil = -1;
  fighter.stunUntil = -1;
  fighter.guard = false;
  fighter.lastSwingId = -1;
  fighter.hitBySwing = -1;
  fighter.respawnAt = -1;
}

export function setFighterEnabled(
  world: World,
  fighter: FighterState,
  enabled: boolean,
): void {
  for (const key of BODY_KEYS) {
    world.getRigidBody(fighter.rig[key])?.setEnabled(enabled);
  }
}

export function removeFighter(world: World, fighter: FighterState): void {
  for (const key of BODY_KEYS) {
    const body = world.getRigidBody(fighter.rig[key]);
    if (body) world.removeRigidBody(body);
  }
}
