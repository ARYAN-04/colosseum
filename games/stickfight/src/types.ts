export interface RigHandles {
  torso: number;
  head: number;
  upperBack: number;
  foreBack: number;
  upperFront: number;
  foreFront: number;
  sword: number;
}

export interface JointHandles {
  neck: number;
  shoulderBack: number;
  elbowBack: number;
  shoulderFront: number;
  elbowFront: number;
  wrist: number;
}

export interface FighterState {
  seat: number;
  kind: 'human' | 'bot';
  label: string;
  side: 1 | -1;
  alive: boolean;
  health: number;
  kills: number;
  deaths: number;
  grounded: boolean;
  prevButtons: number;
  attackStart: number;
  attackUntil: number;
  cooldownUntil: number;
  stunUntil: number;
  guard: boolean;
  lastSwingId: number;
  hitBySwing: number;
  respawnAt: number;
  rig: RigHandles;
  joints: JointHandles;
  swordCollider: number;
  headCollider: number;
}

export interface Effect {
  x: number;
  y: number;
  tick: number;
  kind: 'hit' | 'ko' | 'respawn';
  seat: number;
}

export interface StickState {
  spawnX: number;
  winner: number;
  matchResetAt: number;
  nextSwingId: number;
  fighters: FighterState[];
  effects: Effect[];
}
