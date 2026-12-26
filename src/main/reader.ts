// Reads an HD2 codeplug over an open serial port and returns the assembled blob.
import type { SerialPort } from 'serialport';
import { buildHandshake, buildHandshakePwd, handshakePwdRejected, buildReadRequest, HD2_RADIO_ID } from '../protocol/rdtp.js';
import { exchange, handshake } from './link.js';
import { BLOCKS, BLOB_SIZE } from '../codeplug/layout.js';

const PAGE = 1024;
const CHDATA_TYPE = 8;
// Only read the blocks the editor currently uses. The big ones we don't parse yet
// (contacts=342pg, RX groups, encrypt info, FM/DTMF/roam…) are skipped so a read is fast.
// They get added back as each editor is built. chData is additionally capped to the
// channels that actually exist, instead of all 3000 slots.
const USED_TYPES = new Set([3, 4, 6, 7, 8, 9, 11, 12, 13, 14, 15, 30, 32, 33, 34, 35, 36, 37]); // +contacts(32) +rxGroups(33) so the channel editor shows contact/group NAMES after a read (NOT the 342-pg address book, type 31)

function payloadOf(fr: Buffer): { total: number; payload: Buffer } {
  const len = fr[12] | (fr[13] << 8);
  const body = fr.subarray(14, 14 + len);
  const total = body.length >= 6 ? (body[4] | (body[5] << 8)) : 0;
  return { total, payload: body.subarray(6) };
}

export type Progress = (phase: string, done: number, total: number) => void;
export type BlockLengths = Record<number, number>;
export interface ReadResult { blob: Buffer; lengths: BlockLengths; /** optional blocks this radio didn't send */ missing: number[] }

/** One page. `size` = the length it must have (0 = any): a short page in the middle would shift everything after it. */
async function readPage(port: SerialPort, type: number, page: number, size: number, name: string): Promise<Buffer> {
  const f = await exchange(port, buildReadRequest(type, page), { ok: (r) => { const n = payloadOf(r).payload.length; return n > 0 && (!size || n === size); } });
  if (!f) throw new Error(`the radio stopped answering while reading ${name} (page ${page + 1}). Nothing was changed. Check the cable and read again`);
  return Buffer.from(payloadOf(f).payload);
}
/** How many pages of a block hold real data (the big lists are mostly empty slots). */
function usedPages(type: number, first: Buffer, total: number): number {
  if (first.length < 2) return total;
  const count = first.readUInt16LE(0);
  const need = type === CHDATA_TYPE ? 2 + 3000 * 2 + count * 64
    : type === 32 && count <= 5000 ? 2 + 5000 * 2 + count * 68
      : type === 33 && count <= 250 ? 2 + 250 * 2 + count * 276 : 0;
  return need ? Math.min(total, Math.max(1, Math.ceil(need / PAGE))) : total;
}

const ADDRBOOK_TYPE = 31;
const atrim = (b: Buffer) => { let s = ''; for (const x of b) { if (x === 0 || x === 0xff) break; s += String.fromCharCode(x); } return s; };
export interface AddrBookEntry { alias: string; callType: number; dmrId: number; city: string; state: string; country: string }
export interface AddrBookResult { total: number; contacts: AddrBookEntry[] }
// Read the radio's bulk DMR Address Book (block type 31). Read-only.
// `limit` caps how many contacts to actually transfer (0 = all). At 115200 baud the full
// radioid.net DB (~310k contacts, 21MB) takes ~30 min, so the UI reads a fast preview by default.
export async function readAddrBook(port: SerialPort, progress?: Progress, limit = 0, pwd?: string): Promise<AddrBookResult> {
  const hs = await handshake(port, pwd ? buildHandshakePwd(HD2_RADIO_ID, pwd, false) : buildHandshake(HD2_RADIO_ID));
  if (handshakePwdRejected(hs)) throw new Error('PWD_REQUIRED');   // the radio has a reading password (OEM asks for it)
  if (!hs) throw new Error('handshake failed — is the radio on and cabled?');
  const f0 = await exchange(port, buildReadRequest(ADDRBOOK_TYPE, 0));
  if (!f0) throw new Error('the radio stopped answering. Nothing was read');
  const payload = payloadOf(f0).payload;
  // first 4 bytes = contact count (Int32 LE); all-0xff means empty
  const head = payload.subarray(0, 4);
  const total = head.length === 4 && !head.every((x) => x === 0xff) ? payload.readUInt32LE(0) : 0;
  if (total <= 0 || total > 500000) return { total: 0, contacts: [] };
  const want = limit > 0 ? Math.min(limit, total) : total;
  const needPages = Math.ceil((4 + want * 68) / PAGE);
  const parts: Buffer[] = [Buffer.from(payload)];
  for (let p = 1; p < needPages; p++) {
    parts.push(await readPage(port, ADDRBOOK_TYPE, p, p === needPages - 1 ? 0 : payload.length, 'address book'));
    progress?.('Reading address book', p, needPages);
  }
  const acc = Buffer.concat(parts);
  const out: AddrBookEntry[] = [];
  for (let i = 0; i < want; i++) {
    const o = 4 + i * 68;
    if (o + 68 > acc.length) break;
    const r = acc.subarray(o, o + 68);
    out.push({ alias: atrim(r.subarray(0, 16)), callType: r[16], dmrId: r[17] | (r[18] << 8) | (r[19] << 16), city: atrim(r.subarray(20, 36)), state: atrim(r.subarray(36, 52)), country: atrim(r.subarray(52, 68)) });
  }
  return { total, contacts: out };
}

/** Blocks without which there is no codeplug. The rest may be missing on some firmware. */
const REQUIRED = new Set([6, 7, 8, 30, 32, 33]);

async function readWhole(port: SerialPort, type: number, name: string, step?: (page: number, total: number) => void): Promise<Buffer | null> {
  const f0 = await exchange(port, buildReadRequest(type, 0), { ok: (r) => payloadOf(r).payload.length > 0 });
  if (!f0) return null;
  const first = Buffer.from(payloadOf(f0).payload);
  let total = payloadOf(f0).total;
  if (total < 1 || total > 2000) total = 1;
  const pages = usedPages(type, first, total);
  const parts: Buffer[] = [first]; step?.(1, pages);
  for (let p = 1; p < pages; p++) { parts.push(await readPage(port, type, p, p === total - 1 ? 0 : first.length, name)); step?.(p + 1, pages); }
  return Buffer.concat(parts);
}

export async function readCodeplug(port: SerialPort, progress?: Progress): Promise<ReadResult> {
  const hs = await handshake(port, buildHandshake(HD2_RADIO_ID));
  if (!hs) throw new Error('handshake failed — is the radio on and cabled?');

  const blob = Buffer.alloc(BLOB_SIZE, 0xff);
  const lengths: BlockLengths = {}, missing: number[] = [];
  const totalPagesGuess = 24;   // approximated by pages so the bar reflects the read
  let pagesDone = 0;
  for (const { type, name, offset } of BLOCKS.filter((b) => USED_TYPES.has(b.type))) {
    const data = await readWhole(port, type, name, (p, total) => { pagesDone++; progress?.(`Reading ${name}`, pagesDone, Math.max(totalPagesGuess, pagesDone + total - p)); });
    if (!data) {
      if (REQUIRED.has(type)) throw new Error(`the radio did not send ${name}. Nothing was changed. Check the cable and read again`);
      missing.push(type); continue;
    }
    const len = Math.min(data.length, BLOB_SIZE - offset);
    blob.set(data.subarray(0, len), offset);
    lengths[type] = len;
  }
  progress?.('Done', 1, 1);
  return { blob, lengths, missing };
}

/** Read a single block (by type) into an existing blob at `offset`. Used for lazy-loading big blocks. */
export async function readBlockInto(port: SerialPort, type: number, offset: number, blob: Buffer, progress?: Progress, label = 'Reading'): Promise<void> {
  if (!await handshake(port, buildHandshake(HD2_RADIO_ID))) throw new Error('no response from radio');
  const data = await readWhole(port, type, label, (p, total) => progress?.(label, p, total));
  if (!data) throw new Error('no response from radio');
  blob.set(data.subarray(0, Math.min(data.length, blob.length - offset)), offset);
}

/** Read written blocks back and compare the parts in use with `blob`. Returns the types that differ. */
export async function verifyBlocks(port: SerialPort, types: number[], blob: Buffer, progress?: Progress): Promise<number[]> {
  if (!await handshake(port, buildHandshake(HD2_RADIO_ID))) throw new Error('the radio did not answer');
  const bad: number[] = [];
  for (const [i, type] of types.entries()) {
    const b = BLOCKS.find((x) => x.type === type)!;
    progress?.('Checking', i, types.length);
    const got = await readWhole(port, type, b.name);
    if (!got || !sameInUse(type, blob.subarray(b.offset, b.offset + got.length), got)) bad.push(type);
  }
  progress?.('Checking', types.length, types.length);
  return bad;
}
// Lists with empty slots are compared by count, index and used records: what a radio keeps in an empty slot doesn't matter.
const SLOTTED: Record<number, [max: number, rec: number]> = { 8: [3000, 64], 11: [16, 224], 13: [8, 30], 30: [32, 22], 32: [5000, 68], 33: [250, 276], 36: [50, 128] };
export function sameInUse(type: number, want: Buffer, got: Buffer): boolean {
  const l = SLOTTED[type];
  if (!l) return want.equals(got);
  const [max, rec] = l, n = want.readUInt16LE(0);
  if (got.length < 2 || got.readUInt16LE(0) !== n) return false;
  if (n > max) return n === 0xffff;
  const base = 2 + max * 2;
  for (let k = 0; k < n; k++) {
    const slot = want.readUInt16LE(2 + k * 2), o = base + slot * rec;
    if (got.readUInt16LE(2 + k * 2) !== slot) return false;
    if (o + rec <= got.length && !want.subarray(o, o + rec).equals(got.subarray(o, o + rec))) return false;
  }
  return true;
}
