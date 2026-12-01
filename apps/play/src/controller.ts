import {
  BTN_ATTACK,
  BTN_GUARD,
  BTN_JUMP,
  encodeInput,
  type InputFrame,
} from '@colosseum/sandbox';
import { parseSignal, signalUrl, type SignalMessage } from './signal';
import './controller.css';

const SEAT_LABELS = ['P1', 'P2'];
const SEND_INTERVAL_MS = 1000 / 60;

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
const linkLabel = byId('link-label');
const pad = byId('pad');
const knob = byId('knob');

const heldButtons = new Set<number>();
let moveX = 0;
let moveY = 0;
let seq = 0;
let seat = -1;

let socket: WebSocket | null = null;
let peer: RTCPeerConnection | null = null;
let channel: RTCDataChannel | null = null;
let remoteReady = false;
let pendingIce: RTCIceCandidateInit[] = [];

function showGate(text: string, withForm: boolean): void {
  gateStatus.textContent = text;
  joinForm.classList.toggle('hidden', !withForm);
  gate.classList.remove('hidden');
}

function hideGate(): void {
  gate.classList.add('hidden');
}

function setLink(live: boolean): void {
  linkLabel.textContent = live ? 'linked' : 'idle';
  linkLabel.classList.toggle('live', live);
}

function setSeat(next: number): void {
  seat = next;
  seatLabel.textContent = next >= 0 ? SEAT_LABELS[next] ?? '—' : '—';
  document.body.dataset.seat = String(Math.max(0, next));
}

function sendSignal(payload: unknown): void {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function teardownPeer(): void {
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
  next.onopen = () => {
    hideGate();
    setLink(true);
    navigator.vibrate?.(20);
  };
  next.onclose = () => {
    setLink(false);
    fail('Connection lost. Reload to rejoin.');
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
    const pc = new RTCPeerConnection({ iceServers: [] });
    peer = pc;
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignal({ type: 'ice', candidate: event.candidate.toJSON() });
      }
    };
    pc.ondatachannel = (event) => attachChannel(event.channel);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        fail('Connection failed. Reload to rejoin.');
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
    case 'room_full':
      return 'Both seats are taken.';
    default:
      return `Router error: ${code ?? 'unknown'}`;
  }
}

function fail(message: string): void {
  teardownPeer();
  const dead = socket;
  socket = null;
  dead?.close();
  setLink(false);
  showGate(message, true);
}

async function handleSignal(message: SignalMessage): Promise<void> {
  switch (message.type) {
    case 'joined': {
      setSeat(typeof message.seat === 'number' ? message.seat : -1);
      showGate('Linking with the host…', false);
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

  setSeat(-1);
  setLink(false);
  showGate('Connecting…', false);

  const ws = new WebSocket(
    signalUrl(`?role=controller&room=${encodeURIComponent(code)}`),
  );
  socket = ws;
  ws.onopen = () => showGate(`Waiting for host in ${code}…`, false);
  ws.onmessage = (event) => {
    const message = parseSignal(event.data);
    if (!message) return;
    void handleSignal(message).catch(() => {
      fail('Could not link with the host. Reload to retry.');
    });
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    teardownPeer();
    showGate('Signalling connection closed. Reload to retry.', true);
  };
  ws.onerror = () => showGate('Signalling error. Check the network.', false);
}

function wireButtons(): void {
  const bindings: Array<{ element: HTMLElement; bit: number }> = [
    { element: byId('jump'), bit: BTN_JUMP },
    { element: byId('attack'), bit: BTN_ATTACK },
    { element: byId('guard'), bit: BTN_GUARD },
  ];

  for (const { element, bit } of bindings) {
    element.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      element.setPointerCapture(event.pointerId);
      element.classList.add('active');
      heldButtons.add(bit);
      if (bit === BTN_ATTACK) navigator.vibrate?.(12);
    });
    const release = (event: PointerEvent): void => {
      if (element.hasPointerCapture(event.pointerId)) {
        element.releasePointerCapture(event.pointerId);
      }
      element.classList.remove('active');
      heldButtons.delete(bit);
    };
    element.addEventListener('pointerup', release);
    element.addEventListener('pointercancel', release);
    element.addEventListener('lostpointercapture', () => {
      element.classList.remove('active');
      heldButtons.delete(bit);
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
    const dead = Math.hypot(x, y) < 0.18;
    moveX = dead ? 0 : x;
    moveY = dead ? 0 : y;
    const travel = radius * 0.6;
    knob.style.transform = `translate(${x * travel}px, ${y * travel}px)`;
  };

  const release = (event: PointerEvent): void => {
    if (event.pointerId !== activePointer) return;
    activePointer = null;
    moveX = 0;
    moveY = 0;
    knob.style.transform = 'translate(0px, 0px)';
    pad.classList.remove('active');
  };

  pad.addEventListener('pointerdown', (event) => {
    event.preventDefault();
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
      gateStatus.textContent = 'Room codes are four characters.';
      return;
    }
    history.replaceState(null, '', `?room=${encodeURIComponent(code)}`);
    joinForm.classList.add('hidden');
    connect(code);
  });

  const initial = new URLSearchParams(location.search)
    .get('room')
    ?.trim()
    .toUpperCase();
  if (initial && initial.length === 4) {
    roomInput.value = initial;
    joinForm.classList.add('hidden');
    connect(initial);
  } else {
    showGate('Enter the room code from the laptop.', true);
  }
}

setInterval(() => {
  if (!channel || channel.readyState !== 'open') return;
  let buttons = 0;
  for (const bit of heldButtons) buttons |= bit;
  seq = (seq + 1) & 0xffff;
  const frame: InputFrame = {
    seq,
    buttons,
    moveX,
    moveY,
    aimX: 0,
    aimY: 0,
  };
  const payload = encodeInput(frame);
  channel.send(payload.buffer as ArrayBuffer);
}, SEND_INTERVAL_MS);

wireButtons();
wirePad();
wireJoin();
setLink(false);
setSeat(-1);
