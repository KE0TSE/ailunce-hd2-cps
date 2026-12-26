// Repeaters from a file the user exported from RepeaterBook.com (its CHIRP-format CSV) → HD2 V3 channels.
// Nothing here contacts RepeaterBook.
//
// What the file can't say, so the caller must show it:
//  - Tones: Tone = TSQL should carry one tone in both columns. RepeaterBook sometimes writes two (uplink in rToneFreq,
//    downlink in cToneFreq), and sometimes leaves rToneFreq at its 88.5 default. The likely uplink is used, receive is left
//    open, and `check` is set.
//  - Digital: DIG and Auto mean "digital", not which kind, and the DMR color code is not in the file.
import type { Tone } from './hd2.js';

export interface RbRepeater {
  call: string; place: string; rxMHz: number; txMHz: number; kind: 'fm' | 'dmr'; wide: boolean;
  txTone: Tone; rxTone: Tone; check: string;   // '' or what to verify
  skip: string;                                // '' or why the radio can't use it
}
const RX: [number, number][] = [[136, 225], [400, 520]];
const TX: [number, number][] = [[144, 148], [222, 225], [420, 450]];   // US amateur transmit ranges of the HD2
const inside = (f: number, r: [number, number][]) => r.some(([a, b]) => f >= a && f <= b);
const mhz = (v: number) => Math.round(v * 1e6) / 1e6;

export function parseRepeaterBook(rows: string[][]): RbRepeater[] {
  const head = (rows[0] ?? []).map((h) => h.replace(/^\uFEFF/, '').trim().toLowerCase());
  const at = (k: string) => head.indexOf(k);
  if (at('frequency') < 0 || at('duplex') < 0 || at('rtonefreq') < 0) throw new Error('this is not a RepeaterBook export in CHIRP format. On RepeaterBook, choose Export, then CHIRP');
  const out: RbRepeater[] = [];
  for (const r of rows.slice(1)) {
    const g = (k: string) => (at(k) >= 0 ? r[at(k)] ?? '' : '').trim();
    const rx = Number(g('frequency')), off = Number(g('offset')) || 0, dup = g('duplex');
    if (!(rx > 0)) continue;
    const name = g('name').split(/\s+/), call = (name[0] ?? '').toUpperCase(), place = (g('comment') || name.slice(1).join(' ')).trim();
    const tx = mhz(dup === '-' ? rx - off : dup === '+' ? rx + off : dup === 'split' ? off : rx);
    const mode = g('mode').toUpperCase();
    const kind = mode === 'DIG' || mode === 'AUTO' || mode === 'DMR' ? 'dmr' : 'fm';
    const o: RbRepeater = { call, place, rxMHz: mhz(rx), txMHz: tx, kind, wide: kind === 'fm' && mode !== 'NFM', txTone: { type: 'off' }, rxTone: { type: 'off' }, check: '', skip: '' };
    if (kind === 'dmr') o.check = mode === 'DMR' ? 'set the color code' : 'digital type and color code are not in the file';
    else if (mode !== 'FM' && mode !== 'NFM') o.skip = `${mode === 'DV' ? 'D-STAR' : mode === 'DN' ? 'Fusion' : mode} is not supported by this radio`;
    else tones(o, g);
    if (!o.skip && !inside(o.rxMHz, RX)) o.skip = 'outside the radio\'s bands';
    else if (!o.skip && (dup === 'off' || !inside(o.txMHz, TX))) o.skip = 'transmit frequency is outside the radio\'s range';
    out.push(o);
  }
  if (!out.length) throw new Error('no repeaters found in the file');
  return out;
}

function tones(o: RbRepeater, g: (k: string) => string): void {
  const ct = (k: string): Tone => { const hz = Number(g(k)); return hz > 0 ? { type: 'ctcss', hz } : { type: 'off' }; };
  const pol = (g('dtcspolarity') || 'NN').toUpperCase();
  const dcs = (k: string, p: string): Tone => { const code = parseInt(g(k), 10); return code > 0 ? { type: p === 'R' ? 'dcsI' : 'dcsN', code } : { type: 'off' }; };
  const mode = g('tone');
  if (mode === 'Tone') o.txTone = ct('rtonefreq');
  else if (mode === 'TSQL') {
    const r = Number(g('rtonefreq')), c = Number(g('ctonefreq'));
    if (r === c || !r) o.txTone = o.rxTone = ct('ctonefreq');
    else { o.txTone = { type: 'ctcss', hz: r === 88.5 && c ? c : r || c }; o.check = `the file lists two tones, ${r.toFixed(1)} and ${c.toFixed(1)}`; }
  } else if (mode === 'DTCS') { o.txTone = dcs('dtcscode', pol[0]); o.rxTone = dcs('dtcscode', pol[1]); }
  else if (mode === 'Cross') {
    const [t, r] = (g('crossmode') || 'Tone->Tone').split('->');
    o.txTone = t === 'Tone' ? ct('rtonefreq') : t === 'DTCS' ? dcs('dtcscode', pol[0]) : { type: 'off' };
    o.rxTone = r === 'Tone' ? ct('ctonefreq') : r === 'DTCS' ? dcs('rxdtcscode', pol[1]) : { type: 'off' };
    o.check = 'different transmit and receive tones';
  }
}

/** Channel names, 12 characters at most and not used yet: the call sign, else with its band, else with its frequency. */
export function repeaterNames(list: RbRepeater[], used: Iterable<string>): string[] {
  const taken = new Set(used), seen = new Map<string, number>();
  for (const r of list) seen.set(r.call, (seen.get(r.call) ?? 0) + 1);
  return list.map((r) => {
    const band = r.rxMHz < 200 ? 'VHF' : r.rxMHz < 300 ? '220' : 'UHF', base = r.call.slice(0, 8);
    const opts = [...(seen.get(r.call) === 1 ? [base] : []), `${base} ${band}`, `${base} ${r.rxMHz.toFixed(3)}`.slice(0, 12).replace(/\.$/, '')];
    for (let n = 2; n < 100; n++) opts.push(`${base} ${n}`);
    const name = opts.find((x) => x.trim() && !taken.has(x)) ?? base;
    taken.add(name); return name;
  });
}
