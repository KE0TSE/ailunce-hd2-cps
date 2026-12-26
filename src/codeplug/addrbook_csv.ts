// HD2 V3 Address Book CSV → entries. Columns are found by header name, so the app's own export, the Retevis names and a
// RadioID.net user.csv all load. A file without a header is read in the export's order.
// Limits = the Retevis CPS import: 500,000 contacts, ID 1..16776415, 16 characters per text field, unique IDs.
export interface AddrBookRow { alias: string; callType: number; dmrId: number; city: string; state: string; country: string }
export const ADDRBOOK_MAX = 500000, ADDRBOOK_ID_MAX = 16776415;

const COLS: Record<string, string[]> = {
  alias: ['alias', 'contacts alias', 'callalias'], callsign: ['callsign', 'call sign'], first: ['first_name', 'fname', 'first name'],
  callType: ['calltype', 'call type'], dmrId: ['dmr id', 'radio_id', 'radio id', 'call id', 'contactid', 'id'],
  city: ['city'], state: ['state', 'province'], country: ['country'],
};
const callType = (s: string) => (/^\d+$/.test(s) ? Number(s) : /priv/i.test(s) ? 1 : /all/i.test(s) ? 2 : /group/i.test(s) ? 0 : 1);
// The radio's text is plain ASCII: José → Jose, and nothing cut off mid-word that a shorter name would fit.
const plain = (s: string) => s.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, ' ').trim();
const text = (s: string) => plain(s).slice(0, 16).trimEnd();
const COUNTRY: Record<string, string> = { 'argentina republic': 'Argentina', 'korea republic of': 'South Korea', 'dominican republic': 'Dominican Rep.', 'trinidad and tobago': 'Trinidad+Tobago',
  'bosnia and hercegovina': 'Bosnia Herzegov.', 'bosnia and herzegovina': 'Bosnia Herzegov.' };

export function addrBookFromCsv(rows: string[][]): { entries: AddrBookRow[]; skipped: number } {
  if (!rows.length) throw new Error('the file is empty');
  const head = rows[0].map((c) => c.replace(/^\uFEFF/, '').trim().toLowerCase());
  const at = (k: string) => head.findIndex((h) => COLS[k].includes(h));
  const hasHead = at('dmrId') >= 0;
  const ix = hasHead ? Object.fromEntries(Object.keys(COLS).map((k) => [k, at(k)])) : { alias: 0, callsign: -1, first: -1, callType: 1, dmrId: 2, city: 3, state: 4, country: 5 } as Record<string, number>;
  const seen = new Set<number>(), entries: AddrBookRow[] = []; let skipped = 0;
  for (const r of rows.slice(hasHead ? 1 : 0)) {
    if (!r.some((c) => c.trim())) continue;
    const g = (k: string) => (ix[k] >= 0 ? r[ix[k]] ?? '' : '').trim();
    const id = /^\d+$/.test(g('dmrId')) ? Number(g('dmrId')) : 0, t = ix.callType >= 0 ? callType(g('callType')) : 1;
    const alias = text(g('alias') || `${g('callsign').toUpperCase()} ${plain(g('first')).split(' ')[0]}`);
    if (!alias || id < 1 || id > ADDRBOOK_ID_MAX || t > 2 || seen.has(id)) { skipped++; continue; }
    seen.add(id);
    entries.push({ alias, callType: t, dmrId: id, city: text(g('city')), state: text(g('state')), country: text(COUNTRY[g('country').toLowerCase()] ?? g('country')) });
  }
  if (!entries.length) throw new Error('no contacts with a DMR ID were found. The columns must be: Alias, CallType, DMR ID, City, State, Country');
  if (entries.length > ADDRBOOK_MAX) throw new Error(`${entries.length.toLocaleString()} contacts, but the radio holds ${ADDRBOOK_MAX.toLocaleString()}`);
  return { entries, skipped };
}
