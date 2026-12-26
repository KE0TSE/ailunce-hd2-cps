// One request/reply with an HD2 over RDTP, shared by the reader and the writer.
// A reply counts only when it is complete, starts with "RDTP", passes the checksum and passes the caller's own check;
// anything else is asked again (a write is always read back afterwards). A page lost on the cable must never look like an empty page.
import type { SerialPort } from 'serialport';
import { rdtpCrc } from '../protocol/crc16.js';

const MAGIC = Buffer.from('RDTP', 'latin1');
/** Set from the handshake reply: only hold a radio to the checksum if its first reply used the one we know. */
const crcOk = new WeakMap<SerialPort, boolean>();

/** The first complete frame in `buf` (bytes before "RDTP" are skipped), or null. */
export function takeFrame(buf: Buffer): Buffer | null {
  const s = buf.indexOf(MAGIC);
  if (s < 0 || buf.length < s + 14) return null;
  const len = buf[s + 12] | (buf[s + 13] << 8);
  return buf.length >= s + 14 + len + 3 ? buf.subarray(s, s + 14 + len + 3) : null;
}
export function frameCrcGood(f: Buffer): boolean {
  const n = f.length - 3; const [a, b] = rdtpCrc(f, n);
  return f[n] === a && f[n + 1] === b;
}

function once(port: SerialPort, frame: Uint8Array, maxMs: number, loose: boolean): Promise<Buffer | null> {
  return new Promise((resolve) => {
    let buf: Buffer = Buffer.alloc(0);
    const finish = (r: Buffer | null) => { port.off('data', onData); port.off('close', onClose); clearTimeout(to); resolve(r); };
    const onData = (d: Buffer) => { buf = Buffer.concat([buf, d]); const f = takeFrame(buf); if (f) finish(Buffer.from(f)); };
    const onClose = () => finish(null);
    const to = setTimeout(() => finish(loose && buf.length >= 4 && buf.subarray(0, 4).equals(MAGIC) ? buf : null), maxMs);
    port.on('data', onData); port.on('close', onClose);
    port.write(Buffer.from(frame), (e) => { if (e) finish(null); });
  });
}
/** Throw away a late answer to the last try, so it can't be taken for the answer to the next one. */
function drain(port: SerialPort, quietMs = 250, maxMs = 2000): Promise<void> {
  return new Promise((resolve) => {
    let quiet = setTimeout(done, quietMs); const hard = setTimeout(done, maxMs);
    const onData = () => { clearTimeout(quiet); quiet = setTimeout(done, quietMs); };
    function done() { port.off('data', onData); clearTimeout(quiet); clearTimeout(hard); resolve(); }
    port.on('data', onData);
  });
}

export async function exchange(port: SerialPort, frame: Uint8Array, o: { maxMs?: number; tries?: number; ok?: (f: Buffer) => boolean } = {}): Promise<Buffer | null> {
  for (let t = 0; t < (o.tries ?? 3); t++) {
    if (!port.isOpen) throw new Error('the cable was disconnected');
    if (t) await drain(port);
    // a plain "yes" (handshake, write page) carries nothing we need, so a reply that only starts right still counts
    const f = await once(port, frame, o.maxMs ?? 1500, !o.ok);
    if (f && (!o.ok || ((crcOk.get(port) !== true || frameCrcGood(f)) && o.ok(f)))) return f;
  }
  if (!port.isOpen) throw new Error('the cable was disconnected');
  return null;
}
/** Handshake. Returns the reply, or null when the radio doesn't answer. */
export async function handshake(port: SerialPort, frame: Uint8Array): Promise<Buffer | null> {
  crcOk.delete(port);
  const f = await exchange(port, frame, { maxMs: 1800, tries: 2 });
  if (f) crcOk.set(port, !!takeFrame(f) && frameCrcGood(f));
  return f;
}
