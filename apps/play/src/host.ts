import {
  BTN_ATTACK,
  BTN_GUARD,
  BTN_JUMP,
  decodeInput,
  loadRapier,
  neutralInput,
  Simulation,
  type InputFrame,
} from '@colosseum/sandbox';
import { createStickfight, type StickState } from '@colosseum/stickfight';
import { renderSVG } from 'uqr';
import { parseSignal, signalUrl, type SignalMessage } from './signal';
import './host.css';

declare global {
  interface Window {
    /**
     * Opt-in diagnostics, available with `?debug` on the host URL. The host is
     * already the simulation authority, so exposing a read-only probe keeps
     * end-to-end tests honest without adding a game-side API.
     */
    __colosseum?: () => {
      tick: number;
      hash: number;
      state: StickState;
      positions: Array<{ x: number; y: number } | null>;
    } | null;
  }
}

interface SeatLink {
  peer: string;
  seat: number;
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
  remoteReady: boolean;
  pendingIce: RTCIceCandidateInit[];
}

const PLAYER_NAMES = ['PLAYER ONE', 'PLAYER TWO'];
const BASE_URL_KEY = 'colosseum.baseUrl';
const STEP_MS = 1000 / 60;

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing element #${id}`);
  return element as T;
}

const stage = byId('stage');
const canvas = byId<HTMLCanvasElement>('game');
const banner = byId('banner');
const statusEl = byId('status');
const metricsEl = byId('metrics');
const qrEl = byId('qr');
const baseUrlInput = byId<HTMLInputElement>('base-url');
const copyLinkButton = byId<HTMLButtonElement>('copy-link');

const roomCodeEls = [byId('room-code'), byId('room-code-2')];
const killsEls = [byId('kills-0'), byId('kills-1')];
const healthEls = [byId('health-0'), byId('health-1')];
const seatEls = [byId('seat-0'), byId('seat-1')];

const canvasContext = canvas.getContext('2d');
if (!canvasContext) throw new Error('canvas 2d context unavailable');
const context: CanvasRenderingContext2D = canvasContext;

const links: Array<SeatLink | null> = [null, null];
const latestInputs: Array<InputFrame | null> = [null, null];
const lastSeq = [-1, -1];
const lastInputAt = [0, 0];
const keys = new Set<string>();
let keyboardSeq = 0;

let socket: WebSocket | null = null;
let roomCode = '';
let sim: Simulation<StickState> | null = null;
let cssWidth = 0;
let cssHeight = 0;

function readBaseUrl(): string {
  try {
    return localStorage.getItem(BASE_URL_KEY) ?? location.origin;
  } catch {
    return location.origin;
  }
}

let baseUrl = readBaseUrl();
baseUrlInput.value = baseUrl;

function controllerUrl(): string {
  return `${baseUrl.replace(/\/$/, '')}/controller/?room=${encodeURIComponent(roomCode)}`;
}

function renderQr(): void {
  qrEl.classList.toggle('empty', roomCode === '');
  qrEl.innerHTML = roomCode
    ? renderSVG(controllerUrl(), {
        border: 1,
        ecc: 'M',
        pixelSize: 4,
        blackColor: '#08111f',
        whiteColor: '#ffffff',
      })
    : '';
}

function setStatus(text: string): void {
  statusEl.textContent = text;
}

function send(payload: unknown): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function updateSeatUi(): void {
  for (const seat of [0, 1]) {
    const element = seatEls[seat];
    const state = element?.querySelector('.seat-state');
    if (!element || !state) continue;
    const link = links[seat];
    element.classList.toggle('linked', link !== null);
    if (link) {
      state.textContent = link.channel?.readyState === 'open' ? 'linked' : 'linking';
    } else if (seat === 0) {
      state.textContent = 'keyboard ready';
    } else {
      state.textContent = 'waiting';
    }
  }
}

function dropLink(link: SeatLink): void {
  if (links[link.seat] !== link) return;
  links[link.seat] = null;
  latestInputs[link.seat] = null;
  lastSeq[link.seat] = -1;
  lastInputAt[link.seat] = 0;
  link.channel?.close();
  link.pc.close();
  updateSeatUi();
}

function linkForSeat(seat: unknown): SeatLink | null {
  if (typeof seat !== 'number' || seat < 0 || seat >= links.length) return null;
  return links[seat] ?? null;
}

function receiveInput(seat: number, data: ArrayBuffer): void {
  let frame: InputFrame;
  try {
    frame = decodeInput(data);
  } catch {
    return;
  }
  const previous = lastSeq[seat]!;
  if (previous >= 0) {
    const delta = (frame.seq - previous) & 0xffff;
    if (delta === 0 || delta >= 0x8000) return;
  }
  lastSeq[seat] = frame.seq;
  lastInputAt[seat] = performance.now();
  latestInputs[seat] = frame;
}

async function flushIce(link: SeatLink): Promise<void> {
  const pending = link.pendingIce;
  link.pendingIce = [];
  for (const candidate of pending) {
    await link.pc.addIceCandidate(candidate).catch(() => undefined);
  }
}

async function hostPeer(peer: string, seat: number): Promise<void> {
  const existing = links[seat];
  if (existing) dropLink(existing);

  const pc = new RTCPeerConnection({ iceServers: [] });
  const link: SeatLink = {
    peer,
    seat,
    pc,
    channel: null,
    remoteReady: false,
    pendingIce: [],
  };
  links[seat] = link;

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      send({ type: 'ice', to: peer, candidate: event.candidate.toJSON() });
    }
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') dropLink(link);
    else updateSeatUi();
  };

  // Input is unreliable and unordered: a missed frame is replaced by the next
  // one a few milliseconds later, and stale frames can never apply.
  let channel: RTCDataChannel;
  try {
    channel = pc.createDataChannel('input', {
      ordered: false,
      maxRetransmits: 0,
    });
  } catch {
    channel = pc.createDataChannel('input');
  }
  channel.binaryType = 'arraybuffer';
  channel.onmessage = (event: MessageEvent) => {
    receiveInput(seat, event.data as ArrayBuffer);
  };
  channel.onopen = () => {
    setStatus(`controller linked to seat ${seat + 1}`);
    updateSeatUi();
  };
  channel.onclose = () => {
    if (links[seat] === link) {
      latestInputs[seat] = null;
      lastSeq[seat] = -1;
      lastInputAt[seat] = 0;
    }
    updateSeatUi();
  };
  link.channel = channel;

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    send({
      type: 'offer',
      to: peer,
      sdp: pc.localDescription?.sdp ?? offer.sdp ?? '',
    });
  } catch {
    dropLink(link);
    setStatus('could not negotiate with the controller');
  }
  updateSeatUi();
}

async function handleSignal(message: SignalMessage): Promise<void> {
  switch (message.type) {
    case 'room': {
      if (typeof message.code !== 'string') return;
      roomCode = message.code;
      for (const element of roomCodeEls) element.textContent = roomCode;
      renderQr();
      setStatus('waiting for controllers');
      break;
    }
    case 'peer-joined': {
      if (typeof message.seat === 'number' && message.peer) {
        await hostPeer(message.peer, message.seat);
      }
      break;
    }
    case 'answer': {
      const link = linkForSeat(message.seat);
      if (!link || !message.sdp) return;
      await link.pc.setRemoteDescription({ type: 'answer', sdp: message.sdp });
      link.remoteReady = true;
      await flushIce(link);
      break;
    }
    case 'ice': {
      const link = linkForSeat(message.seat);
      if (!link || !message.candidate) return;
      if (link.remoteReady) {
        await link.pc.addIceCandidate(message.candidate).catch(() => undefined);
      } else {
        link.pendingIce.push(message.candidate);
      }
      break;
    }
    case 'peer-left': {
      const link = linkForSeat(message.seat);
      if (link && link.peer === message.peer) dropLink(link);
      break;
    }
    case 'error': {
      setStatus(`router error: ${message.message ?? 'unknown'}`);
      break;
    }
  }
}

function connectSignaling(): void {
  const ws = new WebSocket(signalUrl('?role=host'));
  socket = ws;
  ws.onopen = () => setStatus('signalling connected');
  ws.onmessage = (event) => {
    const message = parseSignal(event.data);
    if (!message) return;
    void handleSignal(message).catch((error: unknown) => {
      setStatus(`link error: ${String(error)}`);
    });
  };
  ws.onclose = () => {
    setStatus('signalling offline — reload to retry');
  };
}

const CONTROL_KEYS = new Set([
  'a',
  'd',
  'w',
  'j',
  'k',
  ' ',
  'arrowleft',
  'arrowright',
  'arrowup',
]);

function keyboardFrame(): InputFrame {
  const left = keys.has('a') || keys.has('arrowleft');
  const right = keys.has('d') || keys.has('arrowright');
  let buttons = 0;
  if (keys.has('w') || keys.has('arrowup') || keys.has(' ')) buttons |= BTN_JUMP;
  if (keys.has('j')) buttons |= BTN_ATTACK;
  if (keys.has('k')) buttons |= BTN_GUARD;
  keyboardSeq = (keyboardSeq + 1) & 0xffff;
  return {
    seq: keyboardSeq,
    buttons,
    moveX: right ? 1 : left ? -1 : 0,
    moveY: 0,
    aimX: 0,
    aimY: 0,
  };
}

function inputFor(seat: number): InputFrame {
  if (seat === 0 && links[0] === null) return keyboardFrame();
  const frame = latestInputs[seat];
  if (!frame) return neutralInput();
  // A phone that stops sending (screen lock, suspended tab, dead battery
  // without a clean close) must not keep the last direction held forever.
  if (performance.now() - lastInputAt[seat]! > 250) return neutralInput();
  return frame;
}

function updateHud(): void {
  if (!sim) return;
  sim.state.fighters.forEach((fighter, seat) => {
    const health = healthEls[seat];
    if (health) {
      const value = Math.max(0, Math.min(100, fighter.health));
      health.style.width = `${value}%`;
    }
    const kills = killsEls[seat];
    if (kills) kills.textContent = String(fighter.kills);
  });

  if (sim.state.winner >= 0) {
    const remaining = Math.max(
      0,
      Math.ceil((sim.state.matchResetAt - sim.tick) / 60),
    );
    banner.classList.remove('hidden');
    banner.innerHTML = `<strong>${PLAYER_NAMES[sim.state.winner]}</strong><span>next round in ${remaining}s</span>`;
  } else {
    banner.classList.add('hidden');
  }

  metricsEl.textContent = `tick ${sim.tick}`;
}

function resize(): void {
  const rect = stage.getBoundingClientRect();
  cssWidth = Math.max(1, rect.width);
  cssHeight = Math.max(1, rect.height);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(cssWidth * dpr);
  canvas.height = Math.round(cssHeight * dpr);
}

function draw(alpha: number): void {
  if (!sim) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, cssWidth, cssHeight);
  sim.module.render({
    context,
    width: cssWidth,
    height: cssHeight,
    state: sim.state,
    world: sim.world,
    tick: sim.tick,
    alpha,
  });
}

let lastTime = performance.now();
let accumulator = 0;

function loop(now: number): void {
  requestAnimationFrame(loop);
  const elapsed = Math.min(100, now - lastTime);
  lastTime = now;

  if (sim) {
    accumulator += elapsed;
    while (accumulator >= STEP_MS) {
      sim.step([inputFor(0), inputFor(1)]);
      accumulator -= STEP_MS;
    }
  }

  draw(accumulator / STEP_MS);
  updateHud();
}

function wireControls(): void {
  window.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    if (!CONTROL_KEYS.has(key)) return;
    if (key.startsWith('arrow') || key === ' ') event.preventDefault();
    keys.add(key);
    updateSeatUi();
  });
  window.addEventListener('keyup', (event) => {
    keys.delete(event.key.toLowerCase());
    updateSeatUi();
  });
  window.addEventListener('blur', () => {
    keys.clear();
    updateSeatUi();
  });

  baseUrlInput.addEventListener('change', () => {
    baseUrl = baseUrlInput.value.trim() || location.origin;
    baseUrlInput.value = baseUrl;
    try {
      localStorage.setItem(BASE_URL_KEY, baseUrl);
    } catch {
      // Private browsing: the URL still works for this session.
    }
    renderQr();
  });

  copyLinkButton.addEventListener('click', () => {
    if (!roomCode) return;
    void navigator.clipboard?.writeText(controllerUrl()).then(() => {
      copyLinkButton.textContent = 'copied';
      setTimeout(() => {
        copyLinkButton.textContent = 'copy controller link';
      }, 1200);
    });
  });

  window.addEventListener('resize', resize);
}

async function start(): Promise<void> {
  setStatus('loading deterministic physics…');
  renderQr();
  updateSeatUi();
  wireControls();
  resize();

  const rapier = await loadRapier();
  sim = new Simulation({
    rapier,
    module: createStickfight(),
    seats: 2,
    history: 180,
  });

  if (new URLSearchParams(location.search).has('debug')) {
    window.__colosseum = () => {
      const active = sim;
      if (!active) return null;
      const positions = active.state.fighters.map((fighter) => {
        const body = active.world.getRigidBody(fighter.rig.torso);
        if (!body) return null;
        const translation = body.translation();
        return { x: translation.x, y: translation.y };
      });
      return {
        tick: active.tick,
        hash: active.hash(),
        state: active.state,
        positions,
      };
    };
  }

  connectSignaling();
  requestAnimationFrame(loop);
}

void start().catch((error: unknown) => {
  setStatus(`startup failed: ${String(error)}`);
});
