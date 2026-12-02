import {
  BTN_ATTACK,
  BTN_DASH,
  BTN_GUARD,
  BTN_JUMP,
  BTN_START,
  BTN_THROW,
  decodeInput,
  loadRapier,
  neutralInput,
  RollbackSession,
  Simulation,
  type HudPlayerScore,
  type HudSummary,
  type InputFrame,
  type RapierApi,
  type SeatEvent,
  type SeatInfo,
  type SeatKind,
} from '@colosseum/sandbox';
import { createStickfight, type StickState } from '@colosseum/stickfight';
import { renderSVG } from 'uqr';
import { seatColor } from './palette';
import {
  BIN_CONTROLLER_INPUT,
  BIN_NODE_INPUTS,
  decodeControllerFallback,
  decodeNodeInputs,
  decodeSnapshot,
  encodeNodeInputs,
  encodeSnapshot,
  parseSignal,
  signalUrl,
  type RouterSeatRecord,
  type ServerInfo,
  type SignalMessage,
} from './signal';
import './host.css';

declare global {
  interface Window {
    /** Opt-in diagnostics, available with `?debug` on the host URL. */
    __colosseum?: () => {
      tick: number;
      hash: number;
      room: string;
      nodeId: string;
      nodes: string[];
      roster: readonly { seat: number; kind: SeatKind; label: string }[];
      rollbacks: number;
      state: StickState;
      positions: Array<{ seat: number; x: number; y: number } | null>;
    } | null;
  }
}

interface ControllerLink {
  peer: string;
  seat: number;
  pc: RTCPeerConnection;
  channel: RTCDataChannel | null;
  remoteReady: boolean;
  pendingIce: RTCIceCandidateInit[];
  transport: 'linking' | 'rtc' | 'ws';
}

interface SeatMeta {
  seat: number;
  ownerNode: string;
  peerId?: string;
  kind: SeatKind;
  label: string;
}

const BASE_URL_KEY = 'colosseum.baseUrl';
const STEP_MS = 1000 / 60;
const BIN_PING = 0x03;
const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
];

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing element #${id}`);
  return element as T;
}

const stage = byId('stage');
const canvas = byId<HTMLCanvasElement>('game');
const scoresEl = byId('scores');
const phasePill = byId('phase-pill');
const bannerEl = byId('banner');
const healthDockEl = byId('health-dock');
const statusEl = byId('status');
const metricsEl = byId('metrics');
const pauseBtn = byId<HTMLButtonElement>('pause-btn');
const pauseOverlayEl = byId('pause-overlay');
const pauseSubtitleEl = byId('pause-subtitle');
const resumeBtn = byId<HTMLButtonElement>('resume-btn');
const restartMatchBtn = byId<HTMLButtonElement>('restart-match-btn');
const pauseQrBtn = byId<HTMLButtonElement>('pause-qr-btn');
const backToLobbyBtn = byId<HTMLButtonElement>('back-to-lobby-btn');
const lobbyBackdropEl = byId('lobby-backdrop');
const drawerEl = byId('drawer');
const lobbySubtitleEl = byId('lobby-subtitle');
const lobbyFooterEl = byId('lobby-footer');
const startMatchBtn = byId<HTMLButtonElement>('start-match-btn');
const toggleDrawerBtn = byId<HTMLButtonElement>('toggle-drawer');
const closeDrawerBtn = byId<HTMLButtonElement>('close-drawer');
const drawerToggleLabel = byId('drawer-toggle-label');
const playerCountEl = byId('player-count');
const nodeBadgeEl = byId('node-badge');
const qrEl = byId('qr');
const qrModeEl = byId('qr-mode');
const qrUrlPreviewEl = byId('qr-url-preview');
const seatsEl = byId('seats');
const baseUrlInput = byId<HTMLInputElement>('base-url');
const urlChipsEl = byId('url-chips');
const copyLinkButton = byId<HTMLButtonElement>('copy-link');
const addBotButton = byId<HTMLButtonElement>('add-bot');
const toggleKeyboardButton = byId<HTMLButtonElement>('toggle-keyboard');
const joinRoomForm = byId<HTMLFormElement>('join-room-form');
const joinRoomInput = byId<HTMLInputElement>('join-room-input');
const roomCodeEls = [byId('room-code'), byId('room-code-2')];

const canvasContext = canvas.getContext('2d');
if (!canvasContext) throw new Error('canvas 2d context unavailable');
const context: CanvasRenderingContext2D = canvasContext;

let rapierApi: RapierApi | null = null;
let rollback: RollbackSession<StickState> | null = null;
let socket: WebSocket | null = null;

let roomCode = '';
let roomSeed = 1;
let matchNumber = 0;
let myNodeId = '';
let primaryNodeId = '';
let peerNodes = new Set<string>();
let awaitingSnapshot = false;
let inLobby = true;
let paused = false;
let cssWidth = 0;
let cssHeight = 0;
let baseUrl = location.origin;
let reconnectTimer: number | null = null;

const seatRegistry = new Map<number, SeatMeta>();
const controllerLinks = new Map<number, ControllerLink>();
const latestControllerInput = new Map<
  number,
  { frame: InputFrame; seq: number; at: number }
>();
const latchedButtons = new Map<number, number>();
let lastHudKey = '';
let lastMetricsTick = -1;

let keyboardSeat: number | null = null;
let keyboardClaimPending = false;
const localBotSeats = new Set<number>();
const keys = new Set<string>();
let keyboardSeq = 0;

function isLoopbackUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(url);
}

function syncOverlayUI(): void {
  drawerEl.classList.toggle('mode-lobby', inLobby);
  closeDrawerBtn.classList.toggle('hidden', inLobby);
  lobbyFooterEl.classList.toggle('hidden', !inLobby);
  pauseBtn.classList.toggle('hidden', inLobby);
  pauseBtn.classList.toggle('active', paused);
  pauseOverlayEl.classList.toggle('hidden', inLobby || !paused);
  lobbySubtitleEl.textContent = inLobby
    ? 'gather fighters, then start when everyone is ready'
    : 'scan QR to drop in mid-match or manage bots';

  if (inLobby) {
    drawerEl.classList.add('open');
    lobbyBackdropEl.classList.add('open');
    drawerToggleLabel.textContent = 'LOBBY';
  } else {
    lobbyBackdropEl.classList.remove('open');
    const isOpen = drawerEl.classList.contains('open');
    drawerToggleLabel.textContent = isOpen ? 'HIDE' : 'QR';
  }

  if (paused && rollback) {
    const summary = rollback.sim.module.hud?.(rollback.sim.state);
    pauseSubtitleEl.textContent =
      [summary?.arena, summary?.phase].filter(Boolean).join(' · ') || 'MATCH ON HOLD';
  }
}

function setDrawerOpen(open: boolean): void {
  if (inLobby) return;
  drawerEl.classList.toggle('open', open);
  drawerToggleLabel.textContent = open ? 'HIDE' : 'QR';
}

function updateStartButton(): void {
  const count = seatRegistry.size;
  startMatchBtn.disabled = count === 0;
  if (count === 0) {
    startMatchBtn.textContent = 'join with a phone or add a bot';
  } else if (count === 1) {
    startMatchBtn.textContent = 'start practice (1 fighter)';
  } else {
    startMatchBtn.textContent = `start match (${count} fighters)`;
  }
}

function setStatus(text: string): void {
  statusEl.textContent = text;
}

function sendJSON(payload: unknown): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function controllerUrl(): string {
  const clean = baseUrl.replace(/\/$/, '');
  const nodeParam = myNodeId ? `&node=${encodeURIComponent(myNodeId)}` : '';
  return `${clean}/controller/?room=${encodeURIComponent(roomCode)}${nodeParam}`;
}

function renderQr(): void {
  qrEl.classList.toggle('empty', roomCode === '');
  qrUrlPreviewEl.textContent = baseUrl.replace(/^https?:\/\//, '');
  qrEl.innerHTML = roomCode
    ? renderSVG(controllerUrl(), {
        border: 1,
        ecc: 'M',
        pixelSize: 4,
        blackColor: '#141414',
        whiteColor: '#ffffff',
      })
    : '';
  for (const btn of qrModeEl.querySelectorAll<HTMLButtonElement>('.qr-mode-btn')) {
    btn.classList.toggle('active', btn.dataset.url === baseUrl);
  }
}

function renderSeatList(): void {
  const sorted = Array.from(seatRegistry.values()).sort((a, b) => a.seat - b.seat);
  playerCountEl.textContent = `${sorted.length} IN`;
  const totalNodes = Math.max(1, peerNodes.size);
  nodeBadgeEl.textContent = totalNodes === 1 ? '1 laptop' : `${totalNodes} laptops`;

  toggleKeyboardButton.textContent =
    keyboardSeat !== null ? 'leave keyboard' : '+ keyboard';
  toggleKeyboardButton.classList.toggle('active', keyboardSeat !== null);
  updateStartButton();

  if (sorted.length === 0) {
    seatsEl.innerHTML =
      '<div class="seat-empty">Scan the QR code with any phone, or click + Add Bot / + Keyboard.</div>';
    return;
  }

  seatsEl.innerHTML = '';
  for (const meta of sorted) {
    const row = document.createElement('div');
    row.className = 'seat-row';

    const left = document.createElement('div');
    left.className = 'seat-left';
    const swatch = document.createElement('span');
    swatch.className = 'seat-swatch';
    swatch.style.background = seatColor(meta.seat);
    const label = document.createElement('span');
    label.textContent = meta.label;
    left.append(swatch, label);

    const right = document.createElement('div');
    right.className = 'seat-right';
    const tag = document.createElement('span');
    tag.className = 'seat-tag';

    if (meta.kind === 'bot') {
      tag.textContent = meta.ownerNode === myNodeId ? 'BOT' : 'REMOTE BOT';
    } else if (meta.seat === keyboardSeat) {
      tag.textContent = 'KEY';
      tag.classList.add('live');
    } else if (meta.ownerNode !== myNodeId) {
      tag.textContent = 'REMOTE';
      tag.classList.add('live');
    } else {
      const link = controllerLinks.get(meta.seat);
      if (link?.transport === 'rtc') {
        tag.textContent = 'RTC';
        tag.classList.add('live');
      } else if (link?.transport === 'ws') {
        tag.textContent = 'WS';
        tag.classList.add('live');
      } else {
        tag.textContent = 'LINKING';
      }
    }
    right.append(tag);

    if (meta.kind === 'bot' && localBotSeats.has(meta.seat)) {
      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'seat-remove';
      removeBtn.textContent = '×';
      removeBtn.title = 'Remove bot';
      removeBtn.addEventListener('click', () => {
        sendJSON({ type: 'release-seat', seat: meta.seat });
      });
      right.append(removeBtn);
    }

    row.append(left, right);
    seatsEl.append(row);
  }
}

function sortedRosterFromRegistry(): SeatInfo[] {
  return Array.from(seatRegistry.values())
    .sort((a, b) => a.seat - b.seat)
    .map((meta) => ({
      seat: meta.seat,
      kind: meta.kind,
      label: meta.label,
    }));
}

function initSimulation(seed: number, roster: readonly SeatInfo[] = []): void {
  if (!rapierApi) return;
  rollback?.sim.destroy();
  const sim = new Simulation<StickState>({
    rapier: rapierApi,
    module: createStickfight(),
    roster,
    seed,
    history: 240,
  });
  sim.snapshotsEnabled = peerNodes.size > 1;
  rollback = new RollbackSession(sim);
  lastHudKey = '';
  lastMetricsTick = -1;
}

function startMatch(broadcast: boolean, explicitSeed?: number): void {
  if (seatRegistry.size === 0) return;
  matchNumber += 1;
  const seed =
    explicitSeed ?? ((roomSeed + matchNumber * 997) >>> 0 || 1);
  inLobby = false;
  paused = false;
  latchedButtons.clear();
  keys.clear();
  drawerEl.classList.remove('open');
  initSimulation(seed, sortedRosterFromRegistry());
  syncOverlayUI();
  setStatus(
    seatRegistry.size === 1
      ? 'practice started · press P to pause'
      : `match started (${seatRegistry.size} fighters) · press P to pause`,
  );
  if (broadcast && peerNodes.size > 1) {
    sendJSON({ type: 'match-control', to: '*', action: 'start', seed });
  }
}

function setPaused(next: boolean, broadcast: boolean): void {
  if (inLobby || paused === next) return;
  paused = next;
  if (paused) {
    keys.clear();
    latchedButtons.clear();
    setDrawerOpen(false);
    setStatus('match paused');
  } else {
    setStatus('match resumed');
  }
  syncOverlayUI();
  if (broadcast && peerNodes.size > 1) {
    sendJSON({
      type: 'match-control',
      to: '*',
      action: paused ? 'pause' : 'resume',
    });
  }
}

function returnToLobby(broadcast: boolean): void {
  inLobby = true;
  paused = false;
  keys.clear();
  latchedButtons.clear();
  initSimulation(roomSeed, []);
  syncOverlayUI();
  renderSeatList();
  setStatus(`room ${roomCode || 'local'} lobby · start when ready`);
  if (broadcast && peerNodes.size > 1) {
    sendJSON({ type: 'match-control', to: '*', action: 'lobby' });
  }
}

function emitSeatEvent(event: SeatEvent, broadcast: boolean): void {
  if (!rollback || inLobby) return;
  const lead = peerNodes.size > 1 ? 2 : 0;
  const eventTick = rollback.sim.tick + lead;
  rollback.scheduleSeatEvent(eventTick, event);
  if (broadcast && peerNodes.size > 1) {
    sendJSON({ type: 'seat-event', to: '*', tick: eventTick, event });
  }
}

function dropControllerLink(seat: number): void {
  const link = controllerLinks.get(seat);
  if (!link) return;
  controllerLinks.delete(seat);
  latestControllerInput.delete(seat);
  latchedButtons.delete(seat);
  link.channel?.close();
  link.pc.close();
  renderSeatList();
}

function receiveControllerFrame(
  seat: number,
  frame: InputFrame,
  transport: 'rtc' | 'ws',
): void {
  const link = controllerLinks.get(seat);
  if (link && link.transport !== transport) {
    link.transport = transport;
    renderSeatList();
  }
  const prev = latestControllerInput.get(seat);
  if (prev) {
    const delta = (frame.seq - prev.seq) & 0xffff;
    if (delta === 0 || delta >= 0x8000) return;
  }
  const prevButtons = prev?.frame.buttons ?? 0;
  const startEdge = ((frame.buttons & ~prevButtons) & BTN_START) !== 0;

  if (inLobby) {
    latestControllerInput.set(seat, {
      frame,
      seq: frame.seq,
      at: performance.now(),
    });
    if (startEdge && seatRegistry.size > 0) {
      startMatch(true);
    }
    return;
  }

  // Latch any pressed button bit until the next simulation tick consumes it so
  // fast taps between 60 Hz ticks are never dropped.
  if (frame.buttons !== 0) {
    latchedButtons.set(seat, (latchedButtons.get(seat) ?? 0) | frame.buttons);
  }
  latestControllerInput.set(seat, {
    frame,
    seq: frame.seq,
    at: performance.now(),
  });
}

async function flushIce(link: ControllerLink): Promise<void> {
  const pending = link.pendingIce;
  link.pendingIce = [];
  for (const candidate of pending) {
    await link.pc.addIceCandidate(candidate).catch(() => undefined);
  }
}

async function linkController(peer: string, seat: number): Promise<void> {
  dropControllerLink(seat);

  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  const link: ControllerLink = {
    peer,
    seat,
    pc,
    channel: null,
    remoteReady: false,
    pendingIce: [],
    transport: 'linking',
  };
  controllerLinks.set(seat, link);

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      sendJSON({ type: 'ice', to: peer, candidate: event.candidate.toJSON() });
    }
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' && link.transport === 'rtc') {
      link.transport = 'ws';
      renderSeatList();
    }
  };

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
    const buf = event.data as ArrayBuffer;
    if (buf.byteLength === 5 && new Uint8Array(buf)[0] === BIN_PING) {
      if (channel.readyState === 'open') channel.send(buf);
      return;
    }
    try {
      const frame = decodeInput(buf);
      receiveControllerFrame(seat, frame, 'rtc');
    } catch {
      // Ignore malformed frame.
    }
  };
  channel.onopen = () => {
    link.transport = 'rtc';
    setStatus(`P${seat + 1} linked over WebRTC`);
    renderSeatList();
  };
  channel.onclose = () => {
    if (controllerLinks.get(seat) === link && link.transport === 'rtc') {
      link.transport = 'ws';
      renderSeatList();
    }
  };
  link.channel = channel;

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendJSON({
      type: 'offer',
      to: peer,
      sdp: pc.localDescription?.sdp ?? offer.sdp ?? '',
    });
  } catch {
    // Controller will fall back to WebSocket binary automatically.
    link.transport = 'ws';
  }
  renderSeatList();
}

function handleBinaryMessage(buffer: ArrayBuffer): void {
  if (buffer.byteLength === 0) return;
  const tag = new Uint8Array(buffer)[0];
  if (tag === BIN_CONTROLLER_INPUT) {
    const decoded = decodeControllerFallback(buffer);
    if (decoded) {
      receiveControllerFrame(decoded.seat, decoded.frame, 'ws');
    }
    return;
  }
  if (tag === BIN_NODE_INPUTS && rollback && !awaitingSnapshot) {
    const decoded = decodeNodeInputs(buffer);
    if (!decoded) return;
    for (const entry of decoded.entries) {
      rollback.setInput(decoded.tick, entry.seat, entry.frame);
    }
  }
}

async function handleSignal(message: SignalMessage): Promise<void> {
  switch (message.type) {
    case 'room': {
      if (typeof message.code !== 'string') return;
      roomCode = message.code;
      myNodeId = message.peerId ?? 'n1';
      primaryNodeId = message.primaryId ?? myNodeId;
      peerNodes = new Set(message.nodes ?? [myNodeId]);
      seatRegistry.clear();
      for (const seat of Array.from(controllerLinks.keys())) {
        dropControllerLink(seat);
      }
      keyboardSeat = null;
      keyboardClaimPending = false;
      localBotSeats.clear();

      for (const el of roomCodeEls) el.textContent = roomCode;
      renderQr();

      const seed = typeof message.seed === 'number' ? message.seed : 1;
      roomSeed = seed;
      matchNumber = 0;
      inLobby = true;
      paused = false;
      initSimulation(seed, []);
      syncOverlayUI();

      const initialSeats: RouterSeatRecord[] = message.seats ?? [];
      for (const rec of initialSeats) {
        seatRegistry.set(rec.seat, { ...rec });
      }

      if (!message.isPrimary && primaryNodeId && primaryNodeId !== myNodeId) {
        awaitingSnapshot = true;
        setStatus(`joined room ${roomCode} · syncing state from ${primaryNodeId}…`);
        sendJSON({ type: 'snapshot-req', to: primaryNodeId });
      } else {
        awaitingSnapshot = false;
        for (const rec of initialSeats) {
          if (rec.peerId && rec.ownerNode === myNodeId) {
            void linkController(rec.peerId, rec.seat);
          }
        }
        setStatus(`room ${roomCode} lobby · scan QR and start when ready`);
      }
      renderSeatList();
      break;
    }

    case 'match-control': {
      switch (message.action) {
        case 'start':
        case 'restart':
          startMatch(
            false,
            typeof message.seed === 'number' ? message.seed : undefined,
          );
          break;
        case 'pause':
          setPaused(true, false);
          break;
        case 'resume':
          setPaused(false, false);
          break;
        case 'lobby':
          returnToLobby(false);
          break;
      }
      break;
    }

    case 'node-joined': {
      if (message.peer) peerNodes.add(message.peer);
      if (message.primaryId) primaryNodeId = message.primaryId;
      if (rollback) rollback.sim.snapshotsEnabled = peerNodes.size > 1;
      setStatus(`laptop ${message.peer} joined (${peerNodes.size} laptops synced)`);
      renderSeatList();
      break;
    }

    case 'node-left': {
      if (message.peer) peerNodes.delete(message.peer);
      if (message.primaryId) primaryNodeId = message.primaryId;
      if (rollback) rollback.sim.snapshotsEnabled = peerNodes.size > 1;
      setStatus(`laptop ${message.peer} left (${peerNodes.size} online)`);
      renderSeatList();
      break;
    }

    case 'snapshot-req': {
      if (!rollback || !message.from) return;
      const wire = encodeSnapshot(rollback.exportSnapshot());
      sendJSON({
        type: 'snapshot-res',
        to: message.from,
        snapshot: wire,
        lobby: inLobby,
        paused,
      });
      break;
    }

    case 'snapshot-res': {
      if (!rollback || !message.snapshot) return;
      rollback.importSnapshot(decodeSnapshot<StickState>(message.snapshot));
      inLobby = Boolean(message.lobby);
      paused = Boolean(message.paused);
      awaitingSnapshot = false;
      syncOverlayUI();
      setStatus(`synced at tick ${rollback.sim.tick} (${peerNodes.size} laptops)`);
      break;
    }

    case 'seat-event': {
      if (!rollback || awaitingSnapshot) return;
      if (typeof message.tick === 'number' && message.event) {
        rollback.scheduleSeatEvent(message.tick, message.event);
      }
      break;
    }

    case 'peer-joined': {
      if (typeof message.seat !== 'number' || !message.peer) return;
      const seat = message.seat;
      const ownerNode = message.ownerNode ?? myNodeId;
      const label = message.label ?? `P${seat + 1}`;
      seatRegistry.set(seat, {
        seat,
        ownerNode,
        peerId: message.peer,
        kind: 'human',
        label,
      });
      if (ownerNode === myNodeId) {
        emitSeatEvent({ type: 'join', seat, kind: 'human', label }, true);
        await linkController(message.peer, seat);
      }
      renderSeatList();
      break;
    }

    case 'peer-left': {
      if (typeof message.seat !== 'number') return;
      const seat = message.seat;
      const existing = seatRegistry.get(seat);
      seatRegistry.delete(seat);
      dropControllerLink(seat);
      if (existing && (existing.ownerNode === myNodeId || primaryNodeId === myNodeId)) {
        emitSeatEvent(
          { type: 'leave', seat, kind: existing.kind, label: existing.label },
          true,
        );
      }
      renderSeatList();
      break;
    }

    case 'seat-claimed': {
      if (typeof message.seat !== 'number') return;
      const seat = message.seat;
      const ownerNode = message.ownerNode ?? myNodeId;
      const kind: SeatKind = message.kind === 'bot' ? 'bot' : 'human';
      const label = message.label ?? (kind === 'bot' ? `BOT ${seat + 1}` : `P${seat + 1}`);
      seatRegistry.set(seat, { seat, ownerNode, kind, label });
      if (ownerNode === myNodeId) {
        if (kind === 'bot') {
          localBotSeats.add(seat);
        } else if (message.requestId === 'keyboard') {
          keyboardSeat = seat;
          keyboardClaimPending = false;
        }
        emitSeatEvent({ type: 'join', seat, kind, label }, true);
      }
      renderSeatList();
      break;
    }

    case 'seat-released': {
      if (typeof message.seat !== 'number') return;
      const seat = message.seat;
      const existing = seatRegistry.get(seat);
      seatRegistry.delete(seat);
      localBotSeats.delete(seat);
      if (keyboardSeat === seat) keyboardSeat = null;
      if (existing && (existing.ownerNode === myNodeId || primaryNodeId === myNodeId)) {
        emitSeatEvent(
          { type: 'leave', seat, kind: existing.kind, label: existing.label },
          true,
        );
      }
      renderSeatList();
      break;
    }

    case 'answer': {
      if (typeof message.seat !== 'number' || !message.sdp) return;
      const link = controllerLinks.get(message.seat);
      if (!link) return;
      await link.pc.setRemoteDescription({ type: 'answer', sdp: message.sdp });
      link.remoteReady = true;
      await flushIce(link);
      break;
    }

    case 'ice': {
      if (typeof message.seat !== 'number' || !message.candidate) return;
      const link = controllerLinks.get(message.seat);
      if (!link) return;
      if (link.remoteReady) {
        await link.pc.addIceCandidate(message.candidate).catch(() => undefined);
      } else {
        link.pendingIce.push(message.candidate);
      }
      break;
    }

    case 'hash-check': {
      if (
        !rollback ||
        awaitingSnapshot ||
        typeof message.tick !== 'number' ||
        typeof message.hash !== 'number'
      ) {
        return;
      }
      if (message.tick === rollback.sim.tick && message.hash !== rollback.sim.hash()) {
        if (primaryNodeId && primaryNodeId !== myNodeId) {
          awaitingSnapshot = true;
          sendJSON({ type: 'snapshot-req', to: primaryNodeId });
        }
      }
      break;
    }

    case 'error': {
      setStatus(`router error: ${message.message ?? 'unknown'}`);
      break;
    }
  }
}

function connectSignaling(targetRoom = '', strictJoin = false): void {
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const previous = socket;
  socket = null;
  previous?.close();

  const params = new URLSearchParams({ role: strictJoin ? 'node' : 'host' });
  if (targetRoom) params.set('room', targetRoom);
  if (strictJoin) params.set('join', '1');

  const ws = new WebSocket(signalUrl(`?${params.toString()}`));
  ws.binaryType = 'arraybuffer';
  socket = ws;

  ws.onopen = () => setStatus('signalling connected');
  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      handleBinaryMessage(event.data);
      return;
    }
    const message = parseSignal(event.data);
    if (!message) return;
    void handleSignal(message).catch((error: unknown) => {
      setStatus(`link error: ${String(error)}`);
    });
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    setStatus('signalling disconnected · retrying…');
    const retryCode = roomCode;
    reconnectTimer = window.setTimeout(() => {
      connectSignaling(retryCode, false);
    }, 1500);
  };
}

const CONTROL_KEYS = new Set([
  'a',
  'd',
  'w',
  's',
  'j',
  'k',
  'l',
  'u',
  ' ',
  'enter',
  'arrowleft',
  'arrowright',
  'arrowup',
  'arrowdown',
]);

function keyboardFrame(): InputFrame {
  const left = keys.has('a') || keys.has('arrowleft');
  const right = keys.has('d') || keys.has('arrowright');
  const up = keys.has('w') || keys.has('arrowup');
  const down = keys.has('s') || keys.has('arrowdown');
  let buttons = 0;
  if (up || keys.has(' ')) buttons |= BTN_JUMP;
  if (keys.has('j')) buttons |= BTN_ATTACK;
  if (keys.has('k')) buttons |= BTN_GUARD;
  if (keys.has('l')) buttons |= BTN_DASH;
  if (keys.has('u')) buttons |= BTN_THROW;
  if (keys.has('enter')) buttons |= BTN_START;
  keyboardSeq = (keyboardSeq + 1) & 0xffff;
  return {
    seq: keyboardSeq,
    buttons,
    moveX: right ? 1 : left ? -1 : 0,
    moveY: down ? 1 : up ? -1 : 0,
    aimX: 0,
    aimY: 0,
  };
}

function localInputForSeat(seat: number): InputFrame {
  if (seat === keyboardSeat) return keyboardFrame();
  const entry = latestControllerInput.get(seat);
  const latched = latchedButtons.get(seat) ?? 0;
  if (latched !== 0) latchedButtons.set(seat, 0);
  if (!entry) {
    return latched !== 0 ? { ...neutralInput(), buttons: latched } : neutralInput();
  }
  if (performance.now() - entry.at > 300) {
    return latched !== 0 ? { ...neutralInput(), buttons: latched } : neutralInput();
  }
  if ((entry.frame.buttons | latched) === entry.frame.buttons) {
    return entry.frame;
  }
  return { ...entry.frame, buttons: entry.frame.buttons | latched };
}

function stepSimulation(): void {
  if (!rollback || awaitingSnapshot) return;
  const tick = rollback.sim.tick;
  const outgoing: Array<{ seat: number; frame: InputFrame }> = [];

  for (const meta of seatRegistry.values()) {
    if (meta.ownerNode !== myNodeId) continue;
    const frame =
      meta.kind === 'bot' ? neutralInput(tick & 0xffff) : localInputForSeat(meta.seat);
    rollback.setInput(tick, meta.seat, frame);
    if (peerNodes.size > 1) {
      outgoing.push({ seat: meta.seat, frame });
    }
  }

  if (peerNodes.size > 1 && outgoing.length > 0 && socket?.readyState === WebSocket.OPEN) {
    socket.send(encodeNodeInputs(tick, outgoing));
  }

  rollback.advance();

  if (
    peerNodes.size > 1 &&
    primaryNodeId === myNodeId &&
    rollback.sim.tick % 120 === 0
  ) {
    sendJSON({
      type: 'hash-check',
      to: '*',
      tick: rollback.sim.tick,
      hash: rollback.sim.hash(),
    });
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_RADIUS = 32;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function renderHealthDock(scores: readonly HudPlayerScore[]): void {
  const show = !inLobby && scores.length > 0;
  healthDockEl.classList.toggle('hidden', !show);
  if (!show) {
    healthDockEl.innerHTML = '';
    return;
  }

  healthDockEl.innerHTML = '';
  for (const item of scores) {
    const maxHp = Math.max(1, item.maxHealth ?? 220);
    const hp = item.alive ? Math.max(0, Math.min(maxHp, item.health ?? maxHp)) : 0;
    const frac = hp / maxHp;
    const baseColor = item.color ?? seatColor(item.seat);
    const ringColor = item.alive && frac <= 0.3 ? '#d62828' : baseColor;

    const card = document.createElement('div');
    card.className = item.alive ? 'hp-ring-item' : 'hp-ring-item dead';

    const wrap = document.createElement('div');
    wrap.className = 'hp-ring-wrap';

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'hp-ring-svg');
    svg.setAttribute('viewBox', '0 0 80 80');

    const track = document.createElementNS(SVG_NS, 'circle');
    track.setAttribute('class', 'hp-ring-track');
    track.setAttribute('cx', '40');
    track.setAttribute('cy', '40');
    track.setAttribute('r', String(RING_RADIUS));

    const fill = document.createElementNS(SVG_NS, 'circle');
    fill.setAttribute('class', 'hp-ring-fill');
    fill.setAttribute('cx', '40');
    fill.setAttribute('cy', '40');
    fill.setAttribute('r', String(RING_RADIUS));
    fill.setAttribute('stroke', ringColor);
    fill.setAttribute('stroke-dasharray', RING_CIRCUMFERENCE.toFixed(2));
    fill.setAttribute(
      'stroke-dashoffset',
      (RING_CIRCUMFERENCE * (1 - frac)).toFixed(2),
    );

    svg.append(track, fill);

    const center = document.createElement('div');
    center.className = 'hp-ring-center';

    const name = document.createElement('span');
    name.className = 'hp-ring-name';
    name.style.color = baseColor;
    name.textContent = item.label;

    const val = document.createElement('span');
    val.className = 'hp-ring-val';
    val.textContent = item.alive ? String(hp) : 'KO';

    center.append(name, val);

    const badge = document.createElement('span');
    badge.className = 'hp-ring-score';
    badge.textContent = String(item.score);

    wrap.append(svg, center, badge);
    card.append(wrap);

    if (item.alive && item.weapon) {
      const wep = document.createElement('span');
      wep.className = 'hp-ring-weapon';
      wep.textContent = item.weapon;
      card.append(wep);
    }

    healthDockEl.append(card);
  }
}

function renderHud(): void {
  if (!rollback) return;
  const sim = rollback.sim;
  const summary: HudSummary | undefined = sim.module.hud?.(sim.state);

  if (summary) {
    const hudKey = `${inLobby ? 'L' : 'G'}:${paused ? 'P' : 'R'}:${JSON.stringify(summary)}`;
    if (hudKey !== lastHudKey) {
      lastHudKey = hudKey;
      scoresEl.innerHTML = '';
      if (!inLobby) {
        for (const item of summary.scores) {
          const chip = document.createElement('div');
          chip.className = item.alive ? 'score-chip' : 'score-chip dead';
          const dot = document.createElement('span');
          dot.className = 'score-dot';
          dot.style.background = item.color ?? seatColor(item.seat);
          const name = document.createElement('span');
          name.textContent = item.label;
          const val = document.createElement('span');
          val.className = 'score-val';
          val.textContent = String(item.score);
          chip.append(dot, name, val);
          scoresEl.append(chip);
        }
      }

      renderHealthDock(summary.scores);

      const pillText = inLobby
        ? [summary.arena, 'LOBBY'].filter(Boolean).join(' · ')
        : paused
          ? [summary.arena, 'PAUSED'].filter(Boolean).join(' · ')
          : [summary.arena, summary.phase].filter(Boolean).join(' · ');
      phasePill.textContent = pillText;
      phasePill.classList.toggle('hidden', pillText === '');

      if (!inLobby && !paused && summary.banner) {
        bannerEl.classList.remove('hidden');
        bannerEl.innerHTML = '';
        const card = document.createElement('div');
        card.className = 'banner-card';
        const title = document.createElement('strong');
        title.textContent = summary.banner.title;
        card.append(title);
        if (summary.banner.subtitle) {
          const subtitle = document.createElement('span');
          subtitle.textContent = summary.banner.subtitle;
          card.append(subtitle);
        }
        bannerEl.append(card);
      } else {
        bannerEl.classList.add('hidden');
      }
    }
  }

  if (sim.tick - lastMetricsTick >= 15 || lastMetricsTick < 0) {
    lastMetricsTick = sim.tick;
    const stats = rollback.stats();
    const rbText = stats.rollbacks > 0 ? ` · rb ${stats.rollbacks}` : '';
    metricsEl.textContent = `tick ${sim.tick}${rbText}`;
  }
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
  if (!rollback) return;
  const sim = rollback.sim;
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

  if (rollback && !awaitingSnapshot && !paused) {
    accumulator += elapsed;
    while (accumulator >= STEP_MS) {
      stepSimulation();
      accumulator -= STEP_MS;
    }
  } else {
    accumulator = 0;
  }

  draw(accumulator / STEP_MS);
  renderHud();
}

function setBaseUrl(next: string, persist: boolean): void {
  baseUrl = next.trim().replace(/\/$/, '') || location.origin;
  baseUrlInput.value = baseUrl;
  if (persist) {
    try {
      localStorage.setItem(BASE_URL_KEY, baseUrl);
    } catch {
      // Private browsing.
    }
  }
  renderQr();
}

async function discoverUrls(): Promise<void> {
  let saved = '';
  try {
    saved = localStorage.getItem(BASE_URL_KEY) ?? '';
  } catch {
    saved = '';
  }

  let detected: ServerInfo | null = null;
  try {
    const res = await fetch('/api/info');
    if (res.ok) detected = (await res.json()) as ServerInfo;
  } catch {
    detected = null;
  }

  const candidates = new Set<string>();
  if (detected?.publicUrl) candidates.add(detected.publicUrl);
  for (const url of detected?.urls ?? []) candidates.add(url);
  if (!isLoopbackUrl(location.origin)) candidates.add(location.origin);

  const port = detected?.port || location.port || '8080';
  const lanUrl = detected?.lanIps?.[0]
    ? `http://${detected.lanIps[0]}:${port}`
    : '';
  const tailscaleUrl =
    detected?.publicUrl ||
    (detected?.tailscaleIps?.[0]
      ? `http://${detected.tailscaleIps[0]}:${port}`
      : '');

  const modeChoices: Array<{ label: string; url: string }> = [];
  if (lanUrl) modeChoices.push({ label: 'Wi-Fi LAN', url: lanUrl });
  if (tailscaleUrl) modeChoices.push({ label: 'Tailscale', url: tailscaleUrl });

  qrModeEl.innerHTML = '';
  qrModeEl.classList.toggle('hidden', modeChoices.length < 2);
  for (const choice of modeChoices) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'qr-mode-btn';
    btn.dataset.url = choice.url;
    btn.textContent = choice.label;
    btn.addEventListener('click', () => setBaseUrl(choice.url, true));
    qrModeEl.append(btn);
  }

  const preferred =
    (saved && !isLoopbackUrl(saved) ? saved : '') ||
    lanUrl ||
    tailscaleUrl ||
    (!isLoopbackUrl(location.origin) ? location.origin : '') ||
    detected?.urls?.[0] ||
    location.origin;

  setBaseUrl(preferred, false);

  urlChipsEl.innerHTML = '';
  for (const url of candidates) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'url-chip';
    chip.textContent = url.replace(/^https?:\/\//, '');
    chip.addEventListener('click', () => setBaseUrl(url, true));
    urlChipsEl.append(chip);
  }
}

function claimKeyboard(): void {
  if (keyboardSeat !== null || keyboardClaimPending) return;
  keyboardClaimPending = true;
  sendJSON({
    type: 'claim-seat',
    kind: 'human',
    label: 'KEY',
    requestId: 'keyboard',
  });
}

function wireControls(): void {
  window.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    const key = event.key.toLowerCase();
    if (event.key === 'Tab') {
      event.preventDefault();
      if (!inLobby) setDrawerOpen(!drawerEl.classList.contains('open'));
      return;
    }
    if (event.key === 'Escape') {
      if (!inLobby && drawerEl.classList.contains('open')) {
        setDrawerOpen(false);
        return;
      }
      if (!inLobby) {
        event.preventDefault();
        setPaused(!paused, true);
      }
      return;
    }
    if (key === 'p' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      if (!inLobby) {
        event.preventDefault();
        setPaused(!paused, true);
      }
      return;
    }
    if (inLobby) {
      if (event.key === 'Enter' && seatRegistry.size > 0) {
        event.preventDefault();
        startMatch(true);
      }
      return;
    }
    if (paused) return;
    if (!CONTROL_KEYS.has(key)) return;
    if (key.startsWith('arrow') || key === ' ') event.preventDefault();
    keys.add(key);
    if (keyboardSeat === null && !keyboardClaimPending) {
      claimKeyboard();
    }
  });
  window.addEventListener('keyup', (event) => {
    keys.delete(event.key.toLowerCase());
  });
  window.addEventListener('blur', () => {
    keys.clear();
  });

  startMatchBtn.addEventListener('click', () => {
    startMatch(true);
  });

  pauseBtn.addEventListener('click', () => {
    setPaused(!paused, true);
  });

  resumeBtn.addEventListener('click', () => {
    setPaused(false, true);
  });

  restartMatchBtn.addEventListener('click', () => {
    startMatch(true);
  });

  pauseQrBtn.addEventListener('click', () => {
    setDrawerOpen(true);
  });

  backToLobbyBtn.addEventListener('click', () => {
    returnToLobby(true);
  });

  toggleDrawerBtn.addEventListener('click', () => {
    if (inLobby) return;
    setDrawerOpen(!drawerEl.classList.contains('open'));
  });
  closeDrawerBtn.addEventListener('click', () => setDrawerOpen(false));

  addBotButton.addEventListener('click', () => {
    sendJSON({ type: 'claim-seat', kind: 'bot' });
  });

  toggleKeyboardButton.addEventListener('click', () => {
    if (keyboardSeat !== null) {
      sendJSON({ type: 'release-seat', seat: keyboardSeat });
    } else {
      claimKeyboard();
    }
  });

  baseUrlInput.addEventListener('change', () => {
    setBaseUrl(baseUrlInput.value, true);
  });

  copyLinkButton.addEventListener('click', () => {
    if (!roomCode) return;
    void navigator.clipboard?.writeText(controllerUrl()).then(() => {
      copyLinkButton.textContent = 'copied!';
      setTimeout(() => {
        copyLinkButton.textContent = 'copy controller link';
      }, 1200);
    });
  });

  joinRoomForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const code = joinRoomInput.value.trim().toUpperCase();
    if (code.length !== 4) {
      setStatus('room codes are 4 characters');
      return;
    }
    joinRoomInput.value = '';
    connectSignaling(code, true);
  });

  window.addEventListener('resize', resize);
}

async function start(): Promise<void> {
  setStatus('loading deterministic physics…');
  syncOverlayUI();
  renderQr();
  renderSeatList();
  wireControls();
  resize();

  await discoverUrls();
  rapierApi = await loadRapier();
  initSimulation(1);

  if (new URLSearchParams(location.search).has('debug')) {
    window.__colosseum = () => {
      const active = rollback?.sim;
      if (!active || !rollback) return null;
      const positions = active.state.fighters.map((fighter) => {
        const body = active.world.getRigidBody(fighter.rig.torso);
        if (!body) return null;
        const translation = body.translation();
        return { seat: fighter.seat, x: translation.x, y: translation.y };
      });
      return {
        tick: active.tick,
        hash: active.hash(),
        room: roomCode,
        nodeId: myNodeId,
        nodes: Array.from(peerNodes),
        roster: active.roster,
        rollbacks: rollback.stats().rollbacks,
        state: active.state,
        positions,
      };
    };
  }

  const initialRoom = new URLSearchParams(location.search)
    .get('room')
    ?.trim()
    .toUpperCase();
  connectSignaling(initialRoom ?? '', Boolean(initialRoom));
  requestAnimationFrame(loop);
}

void start().catch((error: unknown) => {
  setStatus(`startup failed: ${String(error)}`);
});
