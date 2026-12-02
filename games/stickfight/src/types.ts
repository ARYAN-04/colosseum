export type WeaponKind = 'sword' | 'spear' | 'hammer' | 'knives' | 'blaster';

export type AttackKind =
  | ''
  | 'jab'
  | 'cross'
  | 'kick'
  | 'uppercut'
  | 'stomp'
  | 'sword'
  | 'spear'
  | 'hammer'
  | 'shoot';

export type Phase = 'empty' | 'practice' | 'fight' | 'ko' | 'victory';

export interface RigHandles {
  /** Main dynamic body. Alive: whole-figure capsule. Dead: ragdoll chest. */
  torso: number;
  /**
   * Ragdoll limb bodies, empty while alive. Order: head, back arm upper,
   * back arm lower, front arm upper, front arm lower, back leg upper, back leg
   * lower, front leg upper, front leg lower.
   */
  parts: number[];
  /** Standing capsule collider. */
  capsule: number;
  /** Small chest collider enabled while ragdolled. */
  chest: number;
}

export interface BotState {
  thinkAt: number;
  targetSeat: number;
  goalX: number;
  goalY: number;
  goalItem: number;
  moveX: number;
  jumpHoldUntil: number;
  guardUntil: number;
  aggression: number;
  reaction: number;
  stuckTicks: number;
  lastX: number;
  wantAttack: boolean;
  wantDash: boolean;
  wantThrow: boolean;
  aimX: number;
  aimY: number;
}

export interface FighterState {
  seat: number;
  kind: 'human' | 'bot';
  label: string;
  color: string;
  /** Takes part in the current round (false = waiting for the next one). */
  active: boolean;
  alive: boolean;
  health: number;
  score: number;
  kills: number;
  deaths: number;
  rig: RigHandles;

  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  facing: 1 | -1;
  faceBlend: number;
  runPhase: number;

  grounded: boolean;
  groundTick: number;
  groundCollider: number;
  wallDir: number;
  wallTick: number;
  lastWallDir: number;
  landTick: number;
  jumpTick: number;
  jumpCut: boolean;
  airJumpsLeft: number;
  airDashUsed: boolean;
  controlLockUntil: number;

  prevButtons: number;
  pressJump: number;
  pressAttack: number;
  pressGuard: number;
  pressDash: number;
  pressThrow: number;
  heldButtons: number;
  moveX: number;
  moveY: number;

  dashStart: number;
  dashUntil: number;
  dashCooldownUntil: number;
  invulnUntil: number;
  dashDirX: number;
  dashDirY: number;

  atk: AttackKind;
  atkStart: number;
  atkDirX: number;
  atkDirY: number;
  atkSwing: number;
  atkHits: number[];
  atkCombo: number;
  atkQueued: boolean;

  guardStart: number;
  guarding: boolean;
  parryUntil: number;
  parryLockUntil: number;
  parryFlashTick: number;

  stunUntil: number;
  tumble: boolean;
  hurtTick: number;
  lastHitBy: number;
  lastHitTick: number;

  weapon: WeaponKind | '';
  ammo: number;
  fireCooldownUntil: number;
  pickupLockItem: number;
  pickupLockUntil: number;

  respawnAt: number;
  deathTick: number;
  scarf: number[];
  trail: number[];
  bot: BotState | null;
}

export interface ItemState {
  id: number;
  kind: WeaponKind;
  ammo: number;
  body: number;
  collider: number;
  thrower: number;
  thrownTick: number;
  dangerous: boolean;
  spawnTick: number;
  x: number;
  y: number;
  angle: number;
}

export interface ProjectileState {
  id: number;
  kind: 'knife' | 'bullet';
  owner: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
}

export type EffectKind =
  | 'slash'
  | 'spark'
  | 'burst'
  | 'dust'
  | 'ring'
  | 'text'
  | 'ink'
  | 'stuck'
  | 'drop'
  | 'speed';

export interface Effect {
  id: number;
  kind: EffectKind;
  x: number;
  y: number;
  tick: number;
  life: number;
  color: string;
  angle: number;
  size: number;
  /** Arc span for slashes, direction for sparks, free use elsewhere. */
  extra: number;
  text: string;
}

export interface MoverState {
  body: number;
  collider: number;
  index: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface CrumbleState {
  body: number;
  collider: number;
  index: number;
  stress: number;
  /** 0 solid, 1 shaking, 2 falling, 3 gone. */
  stage: number;
  stageTick: number;
}

export interface ArenaRuntime {
  index: number;
  startTick: number;
  bodies: number[];
  movers: MoverState[];
  crumbles: CrumbleState[];
}

export interface FrozenBody {
  h: number;
  x: number;
  y: number;
  a: number;
  vx: number;
  vy: number;
  w: number;
}

export interface CameraState {
  x: number;
  y: number;
  w: number;
  h: number;
  shake: number;
  shakeX: number;
  shakeY: number;
}

export interface BannerState {
  title: string;
  subtitle: string;
  until: number;
}

export interface StickState {
  phase: Phase;
  phaseUntil: number;
  round: number;
  arenaBag: number[];
  arena: ArenaRuntime;
  fighters: FighterState[];
  items: ItemState[];
  projectiles: ProjectileState[];
  effects: Effect[];
  nextId: number;
  hitstop: number;
  frozen: FrozenBody[];
  cam: CameraState;
  banner: BannerState | null;
  roundWinner: number;
  matchWinner: number;
  nextDropAt: number;
  tick: number;
  fixedArena: number;
  rotateArenas: boolean;
  weaponDrops: boolean;
}
