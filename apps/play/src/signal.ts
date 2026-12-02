import {
  decodeInput,
  encodeInput,
  INPUT_BYTES,
  type InputFrame,
  type SeatEvent,
  type SeatKind,
  type SerializedSnapshot,
} from '@colosseum/sandbox';

export const BIN_CONTROLLER_INPUT = 0x01;
export const BIN_NODE_INPUTS = 0x02;

export interface RouterSeatRecord {
  seat: number;
  ownerNode: string;
  peerId?: string;
  kind: SeatKind;
  label: string;
}

export interface SignalMessage {
  type: string;
  from?: string;
  to?: string;
  peer?: string;
  peerId?: string;
  seat?: number;
  ownerNode?: string;
  hostNode?: string;
  kind?: SeatKind;
  label?: string;
  requestId?: string;
  sdp?: string;
  candidate?: RTCIceCandidateInit;
  message?: string;
  code?: string;
  seed?: number;
  primaryId?: string;
  isPrimary?: boolean;
  nodes?: string[];
  seats?: RouterSeatRecord[];
  tick?: number;
  event?: SeatEvent;
  snapshot?: WireSnapshot;
  hash?: number;
  action?: 'start' | 'pause' | 'resume' | 'restart' | 'lobby';
  lobby?: boolean;
  paused?: boolean;
}

export interface WireSnapshot {
  tick: number;
  worldB64: string;
  state: unknown;
  events: Array<{ a: number; b: number; started: boolean }>;
  rng: { a: number; b: number; c: number; d: number };
  roster: Array<{ seat: number; kind: SeatKind; label: string }>;
}

export interface ServerInfo {
  port?: string;
  publicUrl: string;
  tailscaleIps: string[];
  lanIps: string[];
  urls: string[];
}

export function signalUrl(query: string): string {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${location.host}/ws${query}`;
}

export function parseSignal(data: unknown): SignalMessage | null {
  if (typeof data !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(data);
    if (!parsed || typeof parsed !== 'object') return null;
    const type = (parsed as { type?: unknown }).type;
    return typeof type === 'string' ? (parsed as SignalMessage) : null;
  } catch {
    return null;
  }
}

export function encodeNodeInputs(
  tick: number,
  entries: ReadonlyArray<{ seat: number; frame: InputFrame }>,
): Uint8Array {
  const count = Math.min(255, entries.length);
  const out = new Uint8Array(6 + count * (2 + INPUT_BYTES));
  const view = new DataView(out.buffer);
  view.setUint8(0, BIN_NODE_INPUTS);
  view.setUint32(1, tick >>> 0, true);
  view.setUint8(5, count);
  let offset = 6;
  for (let i = 0; i < count; i++) {
    const entry = entries[i]!;
    view.setUint16(offset, entry.seat & 0xffff, true);
    offset += 2;
    out.set(encodeInput(entry.frame), offset);
    offset += INPUT_BYTES;
  }
  return out;
}

export function decodeNodeInputs(buffer: ArrayBuffer): {
  tick: number;
  entries: Array<{ seat: number; frame: InputFrame }>;
} | null {
  if (buffer.byteLength < 6) return null;
  const view = new DataView(buffer);
  if (view.getUint8(0) !== BIN_NODE_INPUTS) return null;
  const tick = view.getUint32(1, true);
  const count = view.getUint8(5);
  const expected = 6 + count * (2 + INPUT_BYTES);
  if (buffer.byteLength < expected) return null;
  const entries: Array<{ seat: number; frame: InputFrame }> = [];
  let offset = 6;
  for (let i = 0; i < count; i++) {
    const seat = view.getUint16(offset, true);
    offset += 2;
    const frame = decodeInput(new Uint8Array(buffer, offset, INPUT_BYTES));
    offset += INPUT_BYTES;
    entries.push({ seat, frame });
  }
  return { tick, entries };
}

export function decodeControllerFallback(
  buffer: ArrayBuffer,
): { seat: number; frame: InputFrame } | null {
  if (buffer.byteLength < 3 + INPUT_BYTES) return null;
  const view = new DataView(buffer);
  if (view.getUint8(0) !== BIN_CONTROLLER_INPUT) return null;
  const seat = view.getUint16(1, true);
  const frame = decodeInput(new Uint8Array(buffer, 3, INPUT_BYTES));
  return { seat, frame };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function encodeSnapshot<S>(snap: SerializedSnapshot<S>): WireSnapshot {
  return {
    tick: snap.tick,
    worldB64: bytesToBase64(snap.world),
    state: snap.state,
    events: snap.events.map((e) => ({ a: e.a, b: e.b, started: e.started })),
    rng: { ...snap.rng },
    roster: snap.roster.map((r) => ({ ...r })),
  };
}

export function decodeSnapshot<S>(wire: WireSnapshot): SerializedSnapshot<S> {
  return {
    tick: wire.tick,
    world: base64ToBytes(wire.worldB64),
    state: wire.state as S,
    events: wire.events,
    rng: wire.rng,
    roster: wire.roster,
  };
}
