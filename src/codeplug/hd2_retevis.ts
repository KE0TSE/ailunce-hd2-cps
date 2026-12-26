// Import an HD2 V3 codeplug saved by the Retevis CPS (its own .json: HD2_ChannelData, HD2_ZoneData, …).
//
// Only the parts that make up the "contents" of a codeplug are taken: channels, zones, contacts, radio IDs, RX groups, scan
// lists and one-touch calls (the last two point at channels/contacts by number, so they must come along). The zone and channel
// each band was last on are moved to match. Everything else —
// settings, encryption, alarms, the VFOs — stays exactly as it is in the image the import is laid over, normally a fresh Read.
//
// Field positions = the ByteField attributes on HD2_Channel in RetevisCps.Model.dll (CPS 1.5.0). Conversions = the CPS's own
// writer (HD2WriteUtil.GetWriteBytesByData): TX contact "None" is TxContactType 255 (the file's IsValidTxContact flag is
// recomputed from it), power level = ChannelPower, tone type/value come from the *ValueIndex strings.
import {
  BLOB_SIZE, getZoneFormat, setZoneFormat, writeChannelData, writeZoneData, writeContactData, writeRadioIdData,
  writeRxGroupData, writeScanData, writeOneTouchData, applyDmrBasic, parseSettings, parseZones, parseChannels, applySettings, type ChannelEdit, type Tone,
} from './hd2.js';

type Row = Record<string, any>;
export interface RetevisCodeplug { [k: string]: any }

export function isRetevisCodeplug(o: unknown): o is RetevisCodeplug {
  const r = o as RetevisCodeplug;
  return !!r && typeof r === 'object' && r.RadioType === 'HD2' && Array.isArray(r.HD2_ChannelData) && Array.isArray(r.HD2_ZoneData);
}

/** Channels in the fullest zone (more than 16 needs the 32-channel firmware). */
export function retevisMaxZone(o: RetevisCodeplug): number {
  return Math.max(0, ...o.HD2_ZoneData.map((z: Row) => (z.AreaChannelList ?? []).length));
}

/** "0"/"OFF" → off, "100"/"88.5" → CTCSS, "D023N"/"D023I" → DCS. */
export function retevisTone(v: unknown): Tone {
  const s = String(v ?? '').trim().toUpperCase();
  if (!s || s === '0' || s === 'OFF') return { type: 'off' };
  const d = /^D([0-7]{3})([NI])$/.exec(s);
  if (d) return { type: d[2] === 'N' ? 'dcsN' : 'dcsI', code: parseInt(d[1], 10) };
  const hz = Number(s);
  if (!(hz > 0 && hz < 400)) throw new Error(`unknown tone "${s}"`);
  return { type: 'ctcss', hz };
}

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'boolean' ? +v : d);

/** The 64-byte record bytes the channel editor has no field for (its fields are applied on top). */
function channelBase(c: Row): string {
  const r = Buffer.alloc(64, 0);
  r[14] = num(c.ChannelPro) & 7;
  r[15] = num(c.BandWidthFixed) << 6;
  r[43] = (num(c.Reserve_43) & 7) << 5;
  r[46] = num(c.StepIndex) & 0xff;
  r[39] = (num(c.SFR) & 1) << 5;                                        // bit 21 of the big-endian 24-bit field
  // Report / kill / wake contacts: call type (2 bits) + contact type (1 bit) above the 19-bit contact number.
  const ref = (o: number, call: unknown, type: unknown, id: unknown) => {
    const v = ((num(call, 3) & 3) << 20) | ((num(type, 1) & 1) << 19) | (num(id, 0x7ffff) & 0x7ffff);
    r[o] = v >> 16; r[o + 1] = (v >> 8) & 0xff; r[o + 2] = v & 0xff;
  };
  ref(52, c.GpsCallType, c.GPSContactType, c.GpsContact);
  ref(56, c.StunRXCallType, c.StunRXContactType, c.StunRXContact);
  ref(59, c.WakeUpCallType, c.WakeUpContactType, c.WakeUpContact);
  r[62] = num(c.TOTPreAlertTime) & 0xff;
  r[63] = num(c.TOTRekeyTime) & 0xff;
  return r.toString('base64');
}

function channelEdit(c: Row): ChannelEdit {
  const none = num(c.TxContactType) === 255, book = num(c.TxContactType) === 1;
  return {
    raw: channelBase(c),
    num: num(c.ChNum) + 1,
    name: String(c.ChannelSheetName ?? ''),
    modeCode: num(c.ChannelMode), loneWorker: !!c.LoneWorker,
    rxMHz: num(c.ReciverFre), txMHz: num(c.LaunchFre),
    bwCode: num(c.BandWidth), tailElim: num(c.TailElimination), powerFixed: !!c.PowerFixed, pwCode: num(c.ChannelPower, num(c.ChPower) + 1),
    rxTone: retevisTone(c.ReciverValueIndex), txTone: retevisTone(c.LaunchValueIndex), squelch: num(c.SquelchLevel),
    admit: num(c.LaunchPermissions), tot: num(c.LaunchTime),
    dtmfEnable: !!c.DTMFEnable, gpsEnable: !!c.IsGpsEnable, talkaround: num(c.IsOffline_ReversalEnable),
    scramble: !!c.IsScrambleEnable, companding: !!c.IsCompandingEnable, vox: !!c.IsVoxEnable, voxLevel: num(c.VoxLevel), freqStep: num(c.VFOChFreStep),
    autoScan: !!c.Auto_Scan, scanList: num(c.Scan_System), emergencySystem: num(c.Emer_System),
    pttIdType: num(c.PTTIdType), dtmfSystem: num(c.DTMF_System), dtmfCallId: String(c.DTMFCallId ?? ''),
    dmrMode: num(c.DMRWrokingMode), slot: num(c.Slot), colorCode: num(c.ColorCode), rxGroup: num(c.RxGroup), radioId: num(c.RadioId),
    txContactValid: !none, txContactType: none || book ? 1 : 0, txContact: num(book ? c.TxAddrBookContact : c.TxContact),
    encrypt: !!c.EncryptSwitch, encryptType: num(c.EncryptType), encryptKey: num(c.EncryptKey),
    txGps: !!c.TxGPSInfo, rxGps: !!c.RxGPSInfo, mixedMode: !!c.MixedEnable, rxAllPrivateCall: !!c.RxAllPrivateCall, rxAllColorCode: !!c.RxAllColorCode,
    shiftDir: num(c.ShiftUpDir), shiftFreq: num(c.ShiftFreq), gpsInterval: num(c.GpsInfoTxInterval),
  };
}

/** Lay a Retevis codeplug over `base` and return the new image. `massi32` picks the 32-channel zone layout and becomes the
 *  current zone format. Throws, leaving `base` and the format alone, if anything in the file can't be represented. */
export function importRetevisCodeplug(base: Buffer, o: RetevisCodeplug, massi32: boolean): Buffer {
  if (base.length !== BLOB_SIZE) throw new Error('no HD2 codeplug to import into');
  const rows: Row[] = o.HD2_ChannelData.filter((c: Row) => !c.IsVFOCH && num(c.ChNum, -1) >= 0 && c.ChNum < 3000 && String(c.ChannelSheetName ?? '') !== '' && num(c.ReciverFre) > 0);
  const chans = rows.map((c) => {
    try { return channelEdit(c); } catch (e: any) { throw new Error(`channel ${c.ChNum + 1} "${c.ChannelSheetName}": ${e.message}`); }
  });
  const slots = new Set(chans.map((c) => c.num));
  if (slots.size !== chans.length) throw new Error('two channels share the same slot');
  const contacts: Row[] = o.HD2_FavoriteContactData ?? [], ids: Row[] = o.HD2_RadioIdData ?? [];
  const members = (kind: string, name: unknown, list: unknown): number[] => (Array.isArray(list) ? list : []).map((n: number) => {
    if (!slots.has(n + 1)) throw new Error(`${kind} "${name}" uses channel ${n + 1}, which is empty`);
    return n + 1;
  });
  const maxCh = massi32 ? 32 : 16, maxZones = massi32 ? 38 : 64;
  const zones = o.HD2_ZoneData.map((z: Row) => ({ name: String(z.AreaSheetName ?? ''), channels: members('zone', z.AreaSheetName, z.AreaChannelList) }));
  if (zones.length > maxZones) throw new Error(`${zones.length} zones, but the radio holds ${maxZones}`);
  for (const z of zones) if (z.channels.length > maxCh) throw new Error(`zone "${z.name}" has ${z.channels.length} channels, but the limit is ${maxCh}`);
  for (const c of chans) if (c.txContactValid && !c.txContactType && c.modeCode === 1 && (c.txContact ?? 0) >= contacts.length) throw new Error(`channel "${c.name}" uses contact ${(c.txContact ?? 0) + 1}, which does not exist`);

  const out = Buffer.from(base), was = getZoneFormat().rec === 80;
  try {
    setZoneFormat(massi32);
    writeChannelData(out, chans);
    writeZoneData(out, zones);
    writeContactData(out, contacts.map((c) => ({ alias: String(c.CallAlias ?? ''), callType: num(c.CallType), dmrId: num(c.ContactID), city: c.CityAlias ?? '', state: c.ProvStateAlias ?? '', country: c.CountryAlias ?? '', raw: Buffer.alloc(68, 0).toString('base64') })));
    writeRadioIdData(out, ids.map((r) => ({ alias: String(r.Alias ?? ''), id: num(r.RadioId), raw: Buffer.alloc(22, 0).toString('base64') })));
    writeRxGroupData(out, (o.HD2_RXGroupData ?? []).map((g: Row) => ({ name: String(g.Alias ?? ''), members: (g.RXGroupCallList ?? []).filter((n: number) => n < contacts.length), raw: Buffer.alloc(276, 0).toString('base64') })));
    const ref = (v: unknown) => (num(v, 0xffff) === 0xffff ? 0 : num(v) + 1);
    writeScanData(out, (o.HD2_ScanData ?? []).map((s: Row) => ({
      name: String(s.ScanSheetName ?? ''), channels: members('scan list', s.ScanSheetName, s.Channels), txMode: num(s.SpecifyTransmitChannel), scanCond: num(s.ScanConditions),
      hangTime: num(s.HangTime), talkback: !!s.IsTalkback, txChannel: ref(s.TransmitChannel), priCh1: ref(s.PriorityChannel1), priCh2: ref(s.PriorityChannel2), scanMode: num(s.ScanMode),
      raw: Buffer.alloc(224, 0).toString('base64') })));
    if (Array.isArray(o.HD2_OneTouchCallData)) writeOneTouchData(out, o.HD2_OneTouchCallData.map((t: Row) => ({
      enabled: num(t.SystemOneCallFlag, 255) !== 255, callType: num(t.CallType), quickText: num(t.QuickText, 255), contact: num(t.CallContact, 0xffffff), contactType: num(t.ContactType, 255),
      raw: Buffer.alloc(8, 0xff).toString('base64') })));
    // Band A/B remember a zone and a channel by number. Those numbers mean something else now, or nothing (the 32-channel
    // firmware rejects zone 39 and up), so follow them by name, else fall back to the first zone and its first channel.
    if (zones.length) {
      const s = parseSettings(base), names = new Map(parseChannels(base).map((c) => [c.num - 1, c.name]));
      const oldZones = (() => { setZoneFormat(was); try { return parseZones(base).map((z) => z.name); } finally { setZoneFormat(massi32); } })();
      const place = (zone: number, ch: number) => {
        const byName = chans.find((c) => c.name === names.get(ch))?.num;
        if (zone === 0x0fff) return { zone, ch: (byName ?? chans[0].num) - 1 };      // "All Channel"
        const z = Math.max(0, zones.findIndex((x: { name: string }) => x.name === oldZones[zone])), list = zones[z].channels;
        return { zone: z, ch: (byName && list.includes(byName) ? byName : list[0] ?? chans[0].num) - 1 };
      };
      const a = place(s.aZone, s.aCh), b = place(s.bZone, s.bCh);
      applySettings(out, { aZone: a.zone, aCh: a.ch, bZone: b.zone, bCh: b.ch });
    }
    const id = num(o.HD2_DMRSettingData?.RadioID);
    if (id) applyDmrBasic(out, { defaultRadioId: id });
  } catch (e) { setZoneFormat(was); throw e; }
  return out;
}
