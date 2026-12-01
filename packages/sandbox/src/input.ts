/**
 * Wire format for one player's input. Exactly 8 bytes, little endian:
 *
 *   u16 seq      monotonically increasing controller sequence number
 *   u16 buttons  bitfield of BTN_* flags
 *   i8  moveX    -127..127 mapped to -1..1
 *   i8  moveY    -127..127 mapped to -1..1
 *   i8  aimX     -127..127 mapped to -1..1
 *   i8  aimY     -127..127 mapped to -1..1
 *
 * The payload is deliberately small: the backend only relays it, and WebRTC
 * data channels carry it at 60 Hz with negligible overhead.
 */
export interface InputFrame {
  readonly seq: number;
  readonly buttons: number;
  readonly moveX: number;
  readonly moveY: number;
  readonly aimX: number;
  readonly aimY: number;
}

export const INPUT_BYTES = 8;

export const BTN_JUMP = 1 << 0;
export const BTN_ATTACK = 1 << 1;
export const BTN_GUARD = 1 << 2;
export const BTN_START = 1 << 3;
export const BTN_DASH = 1 << 4;
export const BTN_THROW = 1 << 5;

const clampAxis = (v: number): number => (v < -1 ? -1 : v > 1 ? 1 : v);
const quantize = (v: number): number => Math.round(clampAxis(v) * 127);
const dequantize = (v: number): number => clampAxis(v / 127);

export function encodeInput(frame: InputFrame): Uint8Array {
  const out = new Uint8Array(INPUT_BYTES);
  const view = new DataView(out.buffer);
  view.setUint16(0, frame.seq & 0xffff, true);
  view.setUint16(2, frame.buttons & 0xffff, true);
  view.setInt8(4, quantize(frame.moveX));
  view.setInt8(5, quantize(frame.moveY));
  view.setInt8(6, quantize(frame.aimX));
  view.setInt8(7, quantize(frame.aimY));
  return out;
}

export function decodeInput(data: ArrayBuffer | ArrayBufferView): InputFrame {
  const view =
    data instanceof ArrayBuffer
      ? new DataView(data)
      : new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.byteLength < INPUT_BYTES) {
    throw new RangeError(`input payload must be ${INPUT_BYTES} bytes`);
  }
  return {
    seq: view.getUint16(0, true),
    buttons: view.getUint16(2, true),
    moveX: dequantize(view.getInt8(4)),
    moveY: dequantize(view.getInt8(5)),
    aimX: dequantize(view.getInt8(6)),
    aimY: dequantize(view.getInt8(7)),
  };
}

export function normalizeInput(frame: InputFrame): InputFrame {
  return {
    seq: frame.seq & 0xffff,
    buttons: frame.buttons & 0xffff,
    moveX: dequantize(quantize(frame.moveX)),
    moveY: dequantize(quantize(frame.moveY)),
    aimX: dequantize(quantize(frame.aimX)),
    aimY: dequantize(quantize(frame.aimY)),
  };
}

export function inputsEqual(a: InputFrame, b: InputFrame): boolean {
  return (
    (a.buttons & 0xffff) === (b.buttons & 0xffff) &&
    quantize(a.moveX) === quantize(b.moveX) &&
    quantize(a.moveY) === quantize(b.moveY) &&
    quantize(a.aimX) === quantize(b.aimX) &&
    quantize(a.aimY) === quantize(b.aimY)
  );
}

export function neutralInput(seq = 0, buttons = 0): InputFrame {
  return { seq, buttons, moveX: 0, moveY: 0, aimX: 0, aimY: 0 };
}

export function withButtons(frame: InputFrame, buttons: number): InputFrame {
  return { ...frame, buttons };
}

export const hasButton = (frame: InputFrame, button: number): boolean =>
  (frame.buttons & button) !== 0;
