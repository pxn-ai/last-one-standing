/** Minimal growable binary writer / reader for the wire protocol (little endian). */
export class Writer {
  private buf = new ArrayBuffer(1024);
  private dv = new DataView(this.buf);
  private u8a = new Uint8Array(this.buf);
  off = 0;
  private ensure(n: number): void {
    if (this.off + n <= this.buf.byteLength) return;
    let size = this.buf.byteLength * 2;
    while (size < this.off + n) size *= 2;
    const nb = new ArrayBuffer(size);
    new Uint8Array(nb).set(this.u8a);
    this.buf = nb;
    this.dv = new DataView(nb);
    this.u8a = new Uint8Array(nb);
  }
  u8(v: number) { this.ensure(1); this.dv.setUint8(this.off, v); this.off += 1; }
  i8(v: number) { this.ensure(1); this.dv.setInt8(this.off, Math.max(-128, Math.min(127, Math.round(v)))); this.off += 1; }
  u16(v: number) { this.ensure(2); this.dv.setUint16(this.off, Math.max(0, Math.min(65535, Math.round(v))), true); this.off += 2; }
  i16(v: number) { this.ensure(2); this.dv.setInt16(this.off, Math.max(-32768, Math.min(32767, Math.round(v))), true); this.off += 2; }
  u32(v: number) { this.ensure(4); this.dv.setUint32(this.off, v >>> 0, true); this.off += 4; }
  f32(v: number) { this.ensure(4); this.dv.setFloat32(this.off, v, true); this.off += 4; }
  str(s: string) {
    const b = new TextEncoder().encode(s);
    this.u32(b.length);
    this.ensure(b.length);
    this.u8a.set(b, this.off);
    this.off += b.length;
  }
  finish(): ArrayBuffer { return this.buf.slice(0, this.off); }
}

export class Reader {
  private dv: DataView;
  private u8a: Uint8Array;
  off = 0;
  constructor(buf: ArrayBuffer) { this.dv = new DataView(buf); this.u8a = new Uint8Array(buf); }
  u8() { const v = this.dv.getUint8(this.off); this.off += 1; return v; }
  i8() { const v = this.dv.getInt8(this.off); this.off += 1; return v; }
  u16() { const v = this.dv.getUint16(this.off, true); this.off += 2; return v; }
  i16() { const v = this.dv.getInt16(this.off, true); this.off += 2; return v; }
  u32() { const v = this.dv.getUint32(this.off, true); this.off += 4; return v; }
  f32() { const v = this.dv.getFloat32(this.off, true); this.off += 4; return v; }
  str() { const n = this.u32(); const s = new TextDecoder().decode(this.u8a.subarray(this.off, this.off + n)); this.off += n; return s; }
}
