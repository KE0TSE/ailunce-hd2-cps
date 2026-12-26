# MassiOS — custom firmware for the Ailunce HD2 (V3)

MassiOS is a set of **byte patches applied on top of Retevis's official HD2 stock firmware**. It is not a
from-source firmware; it is the stock image with specific bytes changed to add features the stock firmware
lacks (e.g. more channels per zone). It is flashed the same way as a normal firmware update.

---

## ⚠️ READ THIS FIRST — how NOT to brick your radio

**A MassiOS build only fits the stock version it was made from.** Two stock versions are supported: **V3.1.9** and
**V3.2.1**. Every patch is a change at a specific byte offset, and those offsets differ between versions. Flash a MassiOS
build onto a radio running a *different* stock version and the patches land on the wrong code — that can
corrupt or brick the radio.

Before you flash **anything**:

1. **Check your radio's stock firmware version.** On the radio / in the CPS, read *Radio Information → Firmware
   Version*. It must be **V3.1.9** or **V3.2.1**.
2. **Confirm it matches the MassiOS build's stated base.** Every MassiOS release names its base, e.g.
   *"MassiOS 1.0 (base HD2 V3.1.9)"*. If your stock firmware is **not** that exact version, **do not flash it.**
3. **Back up your own stock firmware first.** Read/save your radio's current firmware to a `.bin` and keep it.
   That file is your guaranteed recovery image. Do not rely on someone else's dump.

If your stock version isn't covered yet, MassiOS has to be re-derived for it — ask, don't guess.

### Recovery if a flash goes wrong
The HD2 bootloader can always be re-entered, so a bad flash is recoverable:
1. Power the radio **off**.
2. Hold **PTT** and the **first small button directly below it** (PF1), then power **on** (screen stays dark, top light on = DFU/bootloader mode).
3. Reflash your **stock** `.bin` (or a correct MassiOS build). The radio comes back.

Keep your stock recovery `.bin` on hand every single time you flash.

---

## Version numbers

Format: **`MassiOS <major>.<minor> (base HD2 V<stock>)`**, shown on the radio as **`V<stock>-M<major>.<minor>`**
(e.g. `V3.1.9-M1.0`). The version string always shows **both** the stock base it was built from and the MassiOS
build, so it is always obvious (a) that the radio is modified and (b) which stock it is safe on.

- **Minor** (`M1.0 → M1.1`) = a new feature or patch set on the same stock base.
- **Major** (`M1.x → M2.0`) = **re-based onto a new stock firmware** (all offsets re-derived). A major bump means
  the base version changed — re-check compatibility before flashing.
- `M0.x` = cosmetic-only pre-releases (custom boot image, startup-chime toggle).

---

## Releases

| MassiOS | Base stock | Adds | Status |
|---|---|---|---|
| M0.x | HD2 V3.1.9 | Custom boot image, startup-chime off | Pre-release (cosmetic only) |
| **M1.x** | HD2 V3.2.1 | 32 channels per zone, same patch as V3.1.9 | **Flashed to one HD2 V3 (KE0TSE's) and working** (Dec 25, 2026) |
| **M1.0** | HD2 V3.1.9 | **32 channels per zone** (was 16); max zones 64 → 38 | **✅ Hardware-tested — displays, selects & transmits all 32** |

> **M1.0 note:** raising the per-zone channel limit also lowers the max number of zones from 64 to 38 (the
> firmware's zone storage is a fixed size), and it must be paired with a matching CPS that writes the larger
> zone records. **Never flash an M1.0 firmware without using the matching MassiOS-aware CPS, and vice-versa** —
> a mismatch writes zone data the other side can't read and corrupts your codeplug.
>
> **How M1.0 is built (reproducible):** two kinds of change, all against stock V3.1.9 and all reproduced by
> `patchFirmware({zone32})`. (1) **Byte patches** grow each zone record 48→80 bytes and widen the seven zone-record
> readers that pull a record onto the stack (record stride/length `0x30→0x50`, zone-index cap `0x3F→0x25`,
> max-count `0x40→0x26`, and a stack-frame grow on each reader). (2) A small **code injection**: the on-screen
> channel resolver reads a 16-slot cache that can't be widened in place, so MassiOS writes an 84-byte function
> into unused flash that reads the full 32-channel record, and redirects the display path to it. CPS zone-write
> is a bulk block-copy, so no *other* firmware code is rewritten. Result: all 32 channels display, select and
> transmit on the radio. On-radio keypad zone *editing* still tops out at 16 (build zones in the CPS instead).

---

## How to install the 32-channel firmware, step by step

You need an **Ailunce HD2 V3** on stock **V3.1.9 or V3.2.1**, the **MM ComTech CPS** app, your **programming cable**, and
Ailunce's stock `.bin` for the version your radio runs. Keep that file: it is your recovery image.

The zones go on **before** the firmware. The 32-channel firmware reads larger zone records, and it may not start if the
radio still holds 16-channel ones.

**1. Read the radio** in MM ComTech CPS and Save a copy. Check *Radio Information → Firmware Version*: it must read V3.1.9 or
V3.2.1.

**2. Build the firmware.** On the **Firmware** screen, choose the stock `.bin` for that same version and tick **"Build
32-channels-per-zone patch"**. The app refuses files it doesn't recognize.

**3. Open your 32-channel codeplug.** Either a codeplug saved by MM ComTech CPS with 32-channel zones, or a `.json` from the Retevis
CPS (see below). If its zones hold more than 16 channels, the app asks before switching to the 32-channel layout.

**4. Write it to the radio, then turn the radio off.** Until the new firmware is on, zones will show the wrong channels.

**5. Start the bootloader.** With the radio off, hold **PTT** and the **first small button directly below it** (PF1), and turn it on. The screen stays dark and the top light
comes on. **Probe DFU** should show the radio's bootloader menu; if it doesn't, turn the radio off and try again before flashing.

**6. Flash to radio.** Wait for it to finish and let the radio start.

**7. Check it.** Read the radio again and compare, then step through a zone with more than 16 channels on both VFOs.

### Opening a Retevis CPS codeplug

*File → Open* accepts an HD2 V3 `.json` saved by the Retevis CPS. Read the radio first: the file's channels, zones, contacts,
radio IDs, RX groups, scan lists and one-touch calls are laid over it, and your settings, encryption keys, alarms and VFOs stay as
they are on the radio. The Retevis CPS will save zones with more than 16 channels, but it can't write them to a radio.

**If anything goes wrong:** DFU again (off → PTT+PF1 → on) and flash your **stock `.bin`** back. The radio recovers
every time. A clean power-cycle after any flash is what the programming handshake needs before the CPS will connect.

---

## For the technically curious

- Radio: Ailunce HD2 **V3** ("HD2 pluse"), C-SKY CK803S MCU.
- Patches are derived by reverse-engineering the stock image; MassiOS ships **only the derived offsets/patches**,
  never Retevis's firmware binary (that's their copyright — bring your own stock image).
- The stock bootloader does not signature-check the image, which is why patched firmware boots at all. That also
  means **nothing stops you flashing a wrong-version build** — the version check is on *you*. Hence the rule above.

MassiOS is an independent community modification. It is **not** affiliated with or endorsed by Retevis/Ailunce,
and it voids any warranty. Use at your own risk.
