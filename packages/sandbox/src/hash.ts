/**
 * Canonical 32-bit FNV-1a hash over plain JS state. Used for desync detection
 * and tests. Supports exactly the shapes a game state should use:
 * numbers, strings, booleans, null/undefined, arrays, plain objects, Maps,
 * Sets and typed arrays. Anything else is rejected loudly.
 */

const FNV_OFFSET = 0x811c9dc5;

export class Hasher {
  h = FNV_OFFSET;

  byte(value: number): void {
    this.h ^= value & 0xff;
    this.h = Math.imul(this.h, 0x01000193) >>> 0;
  }

  u32(value: number): void {
    let v = value >>> 0;
    for (let i = 0; i < 4; i++) {
      this.byte(v);
      v >>>= 8;
    }
  }

  f64(value: number): void {
    const n = value === 0 ? 0 : value; // collapse -0
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, Number.isNaN(n) ? NaN : n, true);
    for (let i = 0; i < 8; i++) this.byte(view.getUint8(i));
  }

  string(value: string): void {
    this.u32(value.length);
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      this.byte(code);
      this.byte(code >>> 8);
    }
  }

  value(value: unknown): void {
    if (value === null) {
      this.byte(0x01);
      return;
    }
    switch (typeof value) {
      case 'undefined':
        this.byte(0x02);
        return;
      case 'boolean':
        this.byte(value ? 0x03 : 0x04);
        return;
      case 'number':
        this.byte(0x05);
        this.f64(value);
        return;
      case 'string':
        this.byte(0x06);
        this.string(value);
        return;
      case 'bigint':
        this.byte(0x07);
        this.string(value.toString());
        return;
      case 'object':
        break;
      default:
        throw new TypeError(`cannot hash ${typeof value}`);
    }
    const obj = value as object;
    if (Array.isArray(obj)) {
      this.byte(0x08);
      this.u32(obj.length);
      for (const item of obj) this.value(item);
      return;
    }
    if (obj instanceof Uint8Array) {
      this.byte(0x09);
      this.u32(obj.byteLength);
      for (const b of obj) this.byte(b);
      return;
    }
    if (obj instanceof Map) {
      this.byte(0x0a);
      this.u32(obj.size);
      for (const [k, v] of obj) {
        this.value(k);
        this.value(v);
      }
      return;
    }
    if (obj instanceof Set) {
      this.byte(0x0b);
      this.u32(obj.size);
      for (const v of obj) this.value(v);
      return;
    }
    this.byte(0x0c);
    const keys = Object.keys(obj).sort();
    this.u32(keys.length);
    for (const key of keys) {
      this.string(key);
      this.value((obj as Record<string, unknown>)[key]);
    }
  }
}

export function hashValue(value: unknown): number {
  const hasher = new Hasher();
  hasher.value(value);
  return hasher.h >>> 0;
}

export function toHex(hash: number): string {
  return (hash >>> 0).toString(16).padStart(8, '0');
}
