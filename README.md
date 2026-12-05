# arduino-yule-lights

Arduino Uno RGB controller and companion mobile web app for lighting up a Yule tree using a 4-pin 5V common-anode RGB strip (`R, G, B, 5V`) and a `BC417` (HC-05) Bluetooth serial module (`State, RXD, TXD, GND, VCC, KEY`).

## Project Files

- [`yule_lights/yule_lights.ino`](yule_lights/yule_lights.ino) — Non-blocking Arduino Uno RGB effect controller (8 festive modes + **Shuffle All** randomizer + multi-slot custom sequence engine storing up to 6 sequences / 60 steps in EEPROM, gamma 2.2 curve, dual USB + Bluetooth `SoftwareSerial` listener, Pin 12 `+5V` strip rail option).
- [`web/`](web/index.html) — Mobile-first companion UI with **Controls** (including **Shuffle All**) and a graphical **Sequence Builder** (`Set`, `Hold`, `Change To`, `Breathe`, `Sparkle`, `Flicker`, plus **Sync All & Shuffle**) supporting Android App Bluetooth Classic SPP, Wi-Fi Bridge, Web Bluetooth BLE, and desktop Web Serial.
- [`android/`](android/app/src/main/java/com/yulelights/app/MainActivity.java) — Lightweight Android WebView + `BluetoothSocket` RFCOMM wrapper that packages `web/` into an installable `.apk` for direct control over your `BC417` (`HC-05`) module.
- [`.github/workflows/build-apk.yml`](.github/workflows/build-apk.yml) — GitHub Actions workflow that builds `app-debug.apk` automatically on push to `main`.
- [`bridge/server.py`](bridge/server.py) — Zero-dependency Python HTTP + Server-Sent Events serial bridge serving `web/` over your local Wi-Fi.
- [`start-bridge.bat`](start-bridge.bat) — Windows quick-launcher for the bridge server.
- [`WIRING.md`](WIRING.md) — Exact pinout, resistor voltage divider, strip current-limiting safety notes, and compatibility details.

## Quick Start

1. **Wire your hardware** following [`WIRING.md`](WIRING.md) (especially the `220–330 Ω` resistors on `R, G, B`, Pin `12` for Strip `5V`, and the `1 kΩ / 2 kΩ` voltage divider on `HC-05 RXD`).
2. **Upload the Arduino sketch** to your connected Uno:
   ```powershell
   arduino-cli compile --fqbn arduino:avr:uno .\yule_lights
   arduino-cli upload -p COM5 --fqbn arduino:avr:uno .\yule_lights
   ```
3. **Install the Companion Android APK (for direct `BC417` Bluetooth control):**
   - Commit and push to `main` on GitHub, then open the **Actions** tab → **Build Android APK** → download **`YuleTreeLights-APK`**, unzip, and install `app-debug.apk` on your Android phone.
   - Pair `HC-05` in Android Bluetooth settings (`1234` or `0000`), open **Yule Tree Lights**, select `HC-05`, and tap **Connect**.
4. **Or use the PC Wi-Fi Bridge:**
   ```powershell
   python .\bridge\server.py
   ```
   Visit the printed `http://<your-pc-ip>:8765` URL in Android Chrome and connect to your Arduino's COM port.
