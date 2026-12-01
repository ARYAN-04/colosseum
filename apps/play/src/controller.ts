import {
  BTN_ATTACK,
  BTN_DASH,
  BTN_GUARD,
  BTN_JUMP,
  BTN_START,
  BTN_THROW,
  encodeInput,
  type InputFrame,
} from '@colosseum/sandbox';
import { seatColor } from './palette';
import { parseSignal, signalUrl, type SignalMessage } from './signal';
import './controller.css';

const HEARTBEAT_MS = 50;
const WS_FALLBACK_DELAY_MS = 800;
const PING_INTERVAL_MS = 1500;
const BIN_PING = 0x03;
const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
];

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`missing element #${id}`);
  return element as T;
}

const gate = byId('gate');
const gateStatus = byId('gate-status');
const joinForm = byId<HTMLFormElement>('join-form');
const roomInput = byId<HTMLInputElement>('room-input');
const seatLabel = byId('seat-label');
const roomLabel = byId('room-label');
const linkLabel = byId('link-label');
const pad = byId('pad');
const knob = byId('knob');

const heldButtons = new Set<number>();
let moveX = 0;
let moveY = 0;
let lastSentButtons = -1;
let lastSentQx = 999;
let lastSentQy = 999;
let seq = 0;
let joinedRoom = '';
let preferredNode = '';
let rttMs: number | null = null;

type TransportMode = 'idle' | 'ws' | 'rtc';
let transport: TransportMode = 'idle';

let socket: WebSocket | null = null;
let peer: RTCPeerConnection | null = null;
let channel: RTCDataChannel | null = null;
let remoteReady = false;
let pendingIce: RTCIceCandidateInit[] = [];
let fallbackTimer: number | null = null;
let wakeLockRequested = false;

function requestWakeLock(): void {
  if (wakeLockRequested) return;
  wakeLockRequested = true;
  const nav = navigator as Navigator & {
    wakeLock?: { request(type: 'screen'): Promise<unknown> };
  };
  void nav.wakeLock?.request('screen').catch(() => {
    wakeLockRequested = false;
  });
}

function showGate(text: string, withForm: boolean): void {
  gateStatus.textContent = text;
  joinForm.classList.toggle('hidden', !withForm);
  gate.classList.remove('hidden');
}

function hideGate(): void {
  gate.classList.add('hidden');
}

function renderLinkBadge(): void {
  linkLabel.classList.remove('rtc', 'ws');
  const suffix = rttMs !== null ? ` ${rttMs}ms` : '';
  if (transport === 'rtc') {
    linkLabel.textContent = `RTC${suffix}`;
    linkLabel.classList.add('rtc');
  } else if (transport === 'ws') {
    linkLabel.textContent = `WS${suffix}`;
    linkLabel.classList.add('ws');
  } else {
    linkLabel.textContent = 'IDLE';
  }
}

function setTransport(mode: TransportMode): void {
  if (transport !== mode) {
    rttMs = null;
  }
  transport = mode;
  renderLinkBadge();
}

function handlePingEcho(data: ArrayBuffer): void {
  if (data.byteLength !== 5) return;
  const view = new DataView(data);
  if (view.getUint8(0) !== BIN_PING) return;
  const sent = view.getUint32(1, true);
  const now = Math.round(performance.now()) >>> 0;
  const delta = (now - sent) >>> 0;
  if (delta < 5000) {
    rttMs = delta;
    renderLinkBadge();
  }
}

function sendFrame(force: boolean): void {
  if (transport === 'idle') return;
  let buttons = 0;
  for (const bit of heldButtons) buttons |= bit;
  const qx = Math.round(moveX * 127);
  const qy = Math.round(moveY * 127);
  if (
    !force &&
    buttons === lastSentButtons &&
    qx === lastSentQx &&
    qy === lastSentQy
  ) {
    return;
  }

  // Avoid TCP bufferbloat on non-urgent heartbeats over WebSocket.
  if (
    !force &&
    transport === 'ws' &&
    socket &&
    socket.bufferedAmount > 32
  ) {
    return;
  }

  lastSentButtons = buttons;
  lastSentQx = qx;
  lastSentQy = qy;
  seq = (seq + 1) & 0xffff;
  const frame: InputFrame = {
    seq,
    buttons,
    moveX,
    moveY,
    aimX: moveX,
    aimY: moveY,
  };
  const payload = encodeInput(frame);

  if (transport === 'rtc' && channel?.readyState === 'open') {
    channel.send(payload.buffer as ArrayBuffer);
  } else if (socket?.readyState === WebSocket.OPEN) {
    socket.send(payload.buffer as ArrayBuffer);
  }
}

function sendPing(): void {
  if (transport === 'idle') return;
  const packet = new Uint8Array(5);
  const view = new DataView(packet.buffer);
  view.setUint8(0, BIN_PING);
  view.setUint32(1, Math.round(performance.now()) >>> 0, true);
  if (transport === 'rtc' && channel?.readyState === 'open') {
    channel.send(packet.buffer);
  } else if (socket?.readyState === WebSocket.OPEN && socket.bufferedAmount < 64) {
    socket.send(packet.buffer);
  }
}

function setSeat(next: number, label?: string): void {
  if (next >= 0) {
    seatLabel.textContent = label ?? `P${next + 1}`;
    document.documentElement.style.setProperty('--accent', seatColor(next));
  } else {
    seatLabel.textContent = '—';
  }
}

function sendSignal(payload: unknown): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function clearFallbackTimer(): void {
  if (fallbackTimer !== null) {
    window.clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }
}

function activateWsFallback(): void {
  clearFallbackTimer();
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (channel?.readyState === 'open') return;
  hideGate();
  setTransport('ws');
  sendFrame(true);
  sendPing();
  navigator.vibrate?.(16);
}

function teardownPeer(): void {
  clearFallbackTimer();
  channel?.close();
  channel = null;
  peer?.close();
  peer = null;
  remoteReady = false;
  pendingIce = [];
}

function attachChannel(next: RTCDataChannel): void {
  channel = next;
  next.binaryType = 'arraybuffer';
  next.onmessage = (event: MessageEvent) => {
    if (event.data instanceof ArrayBuffer) {
      handlePingEcho(event.data);
    }
  };
  next.onopen = () => {
    clearFallbackTimer();
    hideGate();
    setTransport('rtc');
    sendFrame(true);
    sendPing();
    navigator.vibrate?.(20);
  };
  next.onclose = () => {
    if (channel === next) channel = null;
    if (socket?.readyState === WebSocket.OPEN) {
      // Seamless fallback to WebSocket binary frames if WebRTC drops.
      setTransport('ws');
    } else {
      setTransport('idle');
      fail('Connection lost. Rejoin to continue.');
    }
  };
}

async function flushIce(): Promise<void> {
  while (pendingIce.length > 0 && peer) {
    const candidate = pendingIce.shift();
    if (!candidate) continue;
    await peer.addIceCandidate(candidate).catch(() => undefined);
  }
}

async function acceptOffer(sdp: string): Promise<void> {
  if (!peer) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    peer = pc;
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignal({ type: 'ice', candidate: event.candidate.toJSON() });
      }
    };
    pc.ondatachannel = (event) => attachChannel(event.channel);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        activateWsFallback();
      }
    };
  }

  await peer.setRemoteDescription({ type: 'offer', sdp });
  remoteReady = true;
  await flushIce();

  const answer = await peer.createAnswer();
  await peer.setLocalDescription(answer);
  sendSignal({
    type: 'answer',
    sdp: peer.localDescription?.sdp ?? answer.sdp ?? '',
  });
}

function explainRouterError(code: string | undefined): string {
  switch (code) {
    case 'room_not_found':
      return 'Room not found. Check the code on the laptop.';
    case 'no_host_online':
      return 'No host is online in that room yet.';
    default:
      return `Router error: ${code ?? 'unknown'}`;
  }
}

function fail(message: string): void {
  teardownPeer();
  const dead = socket;
  socket = null;
  dead?.close();
  setTransport('idle');
  showGate(message, true);
}

async function handleSignal(message: SignalMessage): Promise<void> {
  switch (message.type) {
    case 'joined': {
      setSeat(
        typeof message.seat === 'number' ? message.seat : -1,
        message.label,
      );
      roomLabel.textContent = joinedRoom || 'COLOSSEUM';
      if (typeof RTCPeerConnection === 'undefined') {
        activateWsFallback();
        break;
      }
      showGate('Linking with host…', false);
      clearFallbackTimer();
      fallbackTimer = window.setTimeout(activateWsFallback, WS_FALLBACK_DELAY_MS);
      break;
    }
    case 'host-changed': {
      teardownPeer();
      if (socket?.readyState === WebSocket.OPEN) {
        setTransport('ws');
      }
      break;
    }
    case 'offer': {
      if (!message.sdp) return;
      await acceptOffer(message.sdp);
      break;
    }
    case 'ice': {
      if (!message.candidate) return;
      if (remoteReady && peer) {
        await peer.addIceCandidate(message.candidate).catch(() => undefined);
      } else {
        pendingIce.push(message.candidate);
      }
      break;
    }
    case 'error': {
      fail(explainRouterError(message.message));
      break;
    }
    case 'room-closed': {
      fail('The host closed the room.');
      break;
    }
  }
}

function connect(code: string): void {
  teardownPeer();
  const previous = socket;
  socket = null;
  previous?.close();

  joinedRoom = code;
  setSeat(-1);
  setTransport('idle');
  showGate('Connecting…', false);

  const params = new URLSearchParams({ role: 'controller', room: code });
  if (preferredNode) params.set('node', preferredNode);

  const ws = new WebSocket(signalUrl(`?${params.toString()}`));
  ws.binaryType = 'arraybuffer';
  socket = ws;
  ws.onopen = () => showGate(`Waiting for host in ${code}…`, false);
  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      handlePingEcho(event.data);
      return;
    }
    const message = parseSignal(event.data);
    if (!message) return;
    void handleSignal(message).catch(() => {
      activateWsFallback();
    });
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    teardownPeer();
    setTransport('idle');
    showGate('Disconnected from host. Tap JOIN to reconnect.', true);
  };
  ws.onerror = () => showGate('Network error. Check Wi-Fi or Tailscale.', false);
}

function wireButtons(): void {
  const bindings: Array<{ element: HTMLElement; bit: number; vibe?: number }> = [
    { element: byId('jump'), bit: BTN_JUMP },
    { element: byId('attack'), bit: BTN_ATTACK, vibe: 12 },
    { element: byId('guard'), bit: BTN_GUARD },
    { element: byId('dash'), bit: BTN_DASH, vibe: 8 },
    { element: byId('throw'), bit: BTN_THROW, vibe: 10 },
    { element: byId('start'), bit: BTN_START },
  ];

  for (const { element, bit, vibe } of bindings) {
    element.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      requestWakeLock();
      element.setPointerCapture(event.pointerId);
      element.classList.add('active');
      heldButtons.add(bit);
      sendFrame(true);
      if (vibe) navigator.vibrate?.(vibe);
    });
    const release = (event: PointerEvent): void => {
      if (element.hasPointerCapture(event.pointerId)) {
        element.releasePointerCapture(event.pointerId);
      }
      element.classList.remove('active');
      if (heldButtons.delete(bit)) {
        sendFrame(true);
      }
    };
    element.addEventListener('pointerup', release);
    element.addEventListener('pointercancel', release);
    element.addEventListener('lostpointercapture', () => {
      element.classList.remove('active');
      if (heldButtons.delete(bit)) {
        sendFrame(true);
      }
    });
  }
}

function wirePad(): void {
  let activePointer: number | null = null;

  const update = (event: PointerEvent): void => {
    const rect = pad.getBoundingClientRect();
    const radius = rect.width / 2;
    const dx = (event.clientX - (rect.left + radius)) / radius;
    const dy = (event.clientY - (rect.top + radius)) / radius;
    const length = Math.hypot(dx, dy);
    const scale = length > 1 ? 1 / length : 1;
    const x = dx * scale;
    const y = dy * scale;
    const mag = Math.hypot(x, y);
    if (mag < 0.08) {
      moveX = 0;
      moveY = 0;
    } else {
      // Saturate full deflection at 75% stick travel for snappy touch response.
      const boost = Math.min(1, (mag - 0.08) / 0.67) / mag;
      moveX = Math.max(-1, Math.min(1, x * boost));
      moveY = Math.max(-1, Math.min(1, y * boost));
    }
    const travel = radius * 0.56;
    knob.style.transform = `translate(${x * travel}px, ${y * travel}px)`;
    sendFrame(false);
  };

  const release = (event: PointerEvent): void => {
    if (event.pointerId !== activePointer) return;
    activePointer = null;
    moveX = 0;
    moveY = 0;
    knob.style.transform = 'translate(0px, 0px)';
    pad.classList.remove('active');
    sendFrame(true);
  };

  pad.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    requestWakeLock();
    activePointer = event.pointerId;
    pad.setPointerCapture(event.pointerId);
    pad.classList.add('active');
    update(event);
  });
  pad.addEventListener('pointermove', (event) => {
    if (event.pointerId === activePointer) update(event);
  });
  pad.addEventListener('pointerup', release);
  pad.addEventListener('pointercancel', release);
  pad.addEventListener('lostpointercapture', (event) => {
    if (activePointer === null) return;
    release(event);
  });
}

function wireJoin(): void {
  joinForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const code = roomInput.value.trim().toUpperCase();
    if (code.length !== 4) {
      gateStatus.textContent = 'Room codes are 4 characters.';
      return;
    }
    const nextUrl = preferredNode
      ? `?room=${encodeURIComponent(code)}&node=${encodeURIComponent(preferredNode)}`
      : `?room=${encodeURIComponent(code)}`;
    history.replaceState(null, '', nextUrl);
    joinForm.classList.add('hidden');
    connect(code);
  });

  const search = new URLSearchParams(location.search);
  preferredNode = search.get('node')?.trim() ?? '';
  const initial = search.get('room')?.trim().toUpperCase();
  if (initial && initial.length === 4) {
    roomInput.value = initial;
    joinForm.classList.add('hidden');
    connect(initial);
  } else {
    showGate('Enter the 4-letter room code from the laptop.', true);
  }
}

// Keep-alive heartbeat so the host watchdog never clears a held stick/button.
setInterval(() => {
  sendFrame(true);
}, HEARTBEAT_MS);

setInterval(() => {
  sendPing();
}, PING_INTERVAL_MS);

function preventMobileZoom(): void {
  const isFormTarget = (target: EventTarget | null): boolean =>
    target instanceof HTMLElement &&
    target.closest('#join-form') !== null;

  // iOS Safari ignores viewport user-scalable=no and still zooms on rapid
  // double-taps or pinch gestures unless prevented on touch/gesture events.
  document.addEventListener(
    'touchstart',
    (event) => {
      if (isFormTarget(event.target)) return;
      event.preventDefault();
    },
    { passive: false },
  );

  let lastTouchEnd = 0;
  document.addEventListener(
    'touchend',
    (event) => {
      if (isFormTarget(event.target)) return;
      const now = Date.now();
      if (now - lastTouchEnd <= 350) {
        event.preventDefault();
      }
      lastTouchEnd = now;
    },
    { passive: false },
  );

  document.addEventListener(
    'dblclick',
    (event) => {
      if (isFormTarget(event.target)) return;
      event.preventDefault();
    },
    { passive: false },
  );

  for (const name of ['gesturestart', 'gesturechange', 'gestureend']) {
    document.addEventListener(
      name,
      (event) => {
        event.preventDefault();
      },
      { passive: false },
    );
  }
}

preventMobileZoom();
wireButtons();
wirePad();
wireJoin();
setTransport('idle');
setSeat(-1);
