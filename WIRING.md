# Wiring Guide & Hardware Safety Notes

This guide maps **every pin** on your **5V RGB strip (`R, G, B, 5V`)** and your **BC417 Bluetooth module (`State, RXD, TXD, GND, VCC, KEY`)** to your **Arduino Uno**.

---

## 1. Important Hardware Reality Checks

### A. Driving the 5V RGB Strip Without Transistors / MOSFETs
Because your strip has `R`, `G`, `B`, and `5V` pins, it is a **Common-Anode** RGB strip (`+5V` is shared; `R`, `G`, and `B` turn on when pulled toward `GND`).

- **Arduino Uno pin safety limit:** Each Uno GPIO pin (`9`, `10`, `11`) is rated for **20 mA recommended (40 mA absolute maximum)**.
- A typical 5050 RGB strip draws ~15–20 mA *per LED per channel* — meaning even a 10-LED segment can draw **150–200 mA per channel** and damage the Arduino if wired straight to pins 9, 10, 11 with bare jumper wires.
- **Safe wiring right now (with resistors only):** Put a **`220 Ω` to `330 Ω` current-limiting resistor** in series between each strip color pin (`R`, `G`, `B`) and Arduino pins `9`, `10`, `11`. That caps each Arduino pin safely around **8–15 mA** (note: the shared current makes longer strips dimmer — great for safe testing or short/accent lighting).
- **Full-brightness upgrade later:** Add **3× logic-level N-channel MOSFETs** (e.g. `IRLZ44N` / `IRL540N`) or **3× NPN transistors** (e.g. `2N2222` / `TIP120` with `1 kΩ` base resistors) plus an external 5V supply (with `GND` tied to Arduino `GND`), then switch `Output` in the web app (or `DEFAULT_INVERT_PWM` in `yule_lights/yule_lights.ino`) from `1` to `0`.

### B. BC417 (HC-05) vs. Android Chrome Web Bluetooth
- A chip marked **`BC417`** (no push-button) is a **Bluetooth 2.0 Classic (SPP)** module (`HC-05`/`HC-06` family).
- **Android Chrome's Web Bluetooth API (`navigator.bluetooth`) only supports Bluetooth Low Energy (BLE / GATT)** and cannot discover or connect to `BC417` directly from a standalone HTML page.
- **How to control your tree from Android Chrome right now:**
  1. Pair the `BC417` (`HC-05`) module in Windows Bluetooth settings (default PIN is usually `1234` or `0000`) — Windows creates an **Outgoing Bluetooth COM port** — OR keep the Arduino connected via USB (`COM5`).
  2. Run `python bridge\server.py` (or double-click `start-bridge.bat`) on your PC.
  3. Open the printed `http://<YOUR-PC-IP>:8765` URL in **Android Chrome**.
- **Alternative (direct phone-to-BC417 without a PC):** Install a Bluetooth Classic terminal app on Android (e.g., *Serial Bluetooth Terminal*) and send commands like `M:YULE`, `M:FIRE`, `C:255,145,25`, `B:200`, `P:0`, or replace the `BC417` module with a BLE module (`HM-10` / `AT-09`) to use the **Web Bluetooth (BLE)** tab directly in Android Chrome.

---

## 2. Wireless Module Pinout (`BC417` / `HC-05`)

We use Arduino pins **2** and **4** (`SoftwareSerial`) instead of pins `0`/`1` so USB sketch uploads and serial debugging continue working while the Bluetooth module is wired.

| Module Pin | Connect To (Arduino Uno) | Notes |
|---|---|---|
| **VCC** | **`5V`** | Module has an onboard 3.3V regulator (accepts 3.6V–6V) |
| **GND** | **`GND`** | Common ground with Arduino |
| **TXD** | **Digital Pin `2`** | Direct jumper wire (3.3V HIGH is safely read by Uno RX) |
| **RXD** | **Digital Pin `4` via Voltage Divider** | **Use resistors to step 5V TX down to ~3.3V!** (See diagram below) |
| **State** | *(Optional)* **Digital Pin `7`** | Leave unconnected, or wire to Pin 7 and set `READ_BT_STATE_PIN 1` |
| **KEY** | **Unconnected** (or **`GND`**) | Leave floating or tie to `GND` for normal Bluetooth data mode. Only tie to `3.3V` on power-up for AT configuration mode |

### Voltage Divider for `Pin 4 -> RXD` (3.3V Protection)
Use two resistors (e.g. **`1 kΩ` + `2 kΩ`**, or **`10 kΩ` + `20 kΩ`**; if you only have equal resistors like `1 kΩ + 1 kΩ`, that gives `2.5V`, which is still safe and valid):

```text
Arduino Pin 4 (TX, 5V) ──[ 1 kΩ ]──┬──> HC-05 RXD (~3.3V safe!)
                                   │
                               [ 2 kΩ ]
                                   │
                                  GND
```

---

## 3. RGB Strip Pinout (`R, G, B, 5V`)

### Option A: Safe Resistor-Limited Wiring (Parts You Have Now)
> Best for testing or short strips; keeps Arduino pin current under ~15 mA/channel (and Pin `12` total under ~20 mA).

Because your Bluetooth module is already using the **`5V`** header pin (keep the BT module there — its radio bursts need real `5V` power), **Digital Pin `12`** is configured in `yule_lights.ino` (`USE_GPIO_5V_PIN 1`) to output **`+5V` (`HIGH`)** for the RGB strip, with a built-in duty-cycle limiter so total current through Pin `12` stays safely around **≤ 20 mA**:

| Strip Pin | Connect To (Arduino Uno) | Component Between |
|---|---|---|
| **`5V`** | **Digital Pin `12`** *(set `HIGH` in sketch)* | Direct jumper wire *(only safe with the `220 Ω`–`330 Ω` resistors below!)* |
| **`R`** | **PWM Pin `9`** | **`220 Ω` – `330 Ω` resistor** in series |
| **`G`** | **PWM Pin `10`** | **`220 Ω` – `330 Ω` resistor** in series |
| **`B`** | **PWM Pin `11`** | **`220 Ω` – `330 Ω` resistor** in series |

```text
Arduino D12 ──────────────────────> Strip 5V  (+5V output, ~20 mA max safe cap)
Arduino D9  ──[ 220Ω–330Ω ]───────> Strip R   (Active-LOW PWM)
Arduino D10 ──[ 220Ω–330Ω ]───────> Strip G   (Active-LOW PWM)
Arduino D11 ──[ 220Ω–330Ω ]───────> Strip B   (Active-LOW PWM)
```

> **Important:**
> - **Never** power the Bluetooth module (`BC417`) from Pin `12` — keep `BC417 VCC` on the real **`5V`** pin.
> - **Never** omit the `220 Ω` – `330 Ω` resistors on `R`, `G`, `B` when using Pin `12` as `+5V`, or the strip can overload Pin `12` (`40 mA` absolute max).
> - *(Alternative if you share the `5V` pin via a breadboard/splitter, or connect to `IOREF` if your Uno R3 has an `IOREF` header pin: set `#define USE_GPIO_5V_PIN 0` in `yule_lights.ino` to remove the white-balance current cap.)*

*(Note: Keep `Output: Direct Common-Anode (Active-LOW)` enabled — this is the default in `yule_lights.ino`.)*

### Option B: Full-Brightness Upgrade (With 3× N-Channel Logic-Level MOSFETs)
If you pick up 3× logic-level N-MOSFETs (e.g., `IRLZ44N`) and a 5V power supply for a long Yule tree strip:
1. Strip `5V` -> External `5V+` power supply (connect power supply `GND` to Arduino `GND`).
2. Strip `R`, `G`, `B` -> MOSFET **Drain** pins.
3. MOSFET **Source** pins -> `GND`.
4. Arduino pins `9`, `10`, `11` -> `220 Ω` gate resistors -> MOSFET **Gate** pins (plus `10 kΩ` pull-down resistors from each Gate to `GND`).
5. Set `#define DEFAULT_INVERT_PWM 0` in `yule_lights.ino` (or toggle `Output` in the web UI and click **Save Startup Defaults**).

---

## 4. Serial & Bluetooth Text Commands (9600 Baud)

Both USB (`COM5`) and Bluetooth (`BC417`) accept newline-terminated (`\n`) commands:

| Command | Meaning | Example |
|---|---|---|
| `P:1` / `P:0` | Power ON / OFF | `P:1` |
| `M:<MODE>` | Effect (`SOLID`, `YULE`, `FIRE`, `RAINBOW`, `TWINKLE`, `BREATHE`, `AURORA`, `CANDY`, `CUSTOM`, `SHUFFLE`) | `M:SHUFFLE` |
| `C:r,g,b` | Solid RGB color (`0–255`) | `C:255,145,25` |
| `T:r,g,b` | Update tint without leaving `BREATHE`/`TWINKLE` | `T:255,200,90` |
| `B:<0-255>` | Master brightness | `B:210` |
| `S:<1-100>` | Animation speed | `S:45` |
| `I:<0\|1>` | Polarity (`1` = direct active-LOW, `0` = MOSFET active-HIGH) | `I:1` |
| `SEQCLR` / `SEQCLR:<slot>` | Clear all slots or one slot (`0–5`) | `SEQCLR:0` |
| `SEQSLOT:<0-5>` | Select custom sequence slot (`0–5`) | `SEQSLOT:1` |
| `SEQLOOP:<slot>,<0\|1>` | Loop custom slot (`1` = loop, `0` = once) | `SEQLOOP:1,1` |
| `SEQADD:<op>,<r>,<g>,<b>,<ds>` | Append custom step (`op`: `S`=Set, `H`=Hold, `C`=ChangeTo, `B`=Breathe, `K`=Sparkle, `F`=Flicker; `ds` in `0.1s`) | `SEQADD:C,255,255,255,20` |
| `SEQPLAY:<slot>,<0\|1>` | Start custom sequence slot | `SEQPLAY:0,1` |
| `SEQ?` | Read current custom sequence back | `SEQ?` |
| `SAVE` | Persist current settings & sequence to EEPROM | `SAVE` |
| `BTRATE:<n>` | Set Bluetooth baud (`9600`, `19200`, `38400`, `57600`, `115200`) | `BTRATE:38400` |
| `STATUS` or `?` | Print current state | `STATUS` |
