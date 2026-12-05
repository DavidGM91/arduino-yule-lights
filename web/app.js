// Yule Tree Lights Controller — Companion Mobile Web App
// Supports:
//   1. Android App Native Bridge (window.AndroidBT — direct BC417/HC-05 Classic SPP)
//   2. Wi-Fi Bridge (works with BC417 / HC-05 Classic Bluetooth COM port or USB COM5)
//   3. Web Bluetooth BLE (for HM-10 / AT-09 / Nordic UART modules)
//   4. Web Serial (for desktop Chrome over USB or paired BT COM port)

const hasAndroidBt = typeof window.AndroidBT !== 'undefined';

const BLE_SERVICES = [
  { service: 0xffe0, rx: 0xffe1, tx: 0xffe1 },
  {
    service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    tx: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
    rx: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
  },
];

const state = {
  transport: hasAndroidBt ? 'classic' : 'bridge', // 'classic' | 'bridge' | 'ble' | 'serial'
  connected: false,
  power: 1,
  mode: 'YULE',
  r: 255,
  g: 145,
  b: 25,
  brightness: 210,
  speed: 45,
  invertPwm: 1,
};

const els = {
  powerBtn: document.getElementById('powerBtn'),
  powerBtnText: document.getElementById('powerBtnText'),
  connIndicator: document.getElementById('connIndicator'),
  statusText: document.getElementById('statusText'),
  transportBadge: document.getElementById('transportBadge'),
  activeModeLabel: document.getElementById('activeModeLabel'),
  rgbReadout: document.getElementById('rgbReadout'),

  modeClassicBtn: document.getElementById('modeClassicBtn'),
  modeBridgeBtn: document.getElementById('modeBridgeBtn'),
  modeBleBtn: document.getElementById('modeBleBtn'),
  modeSerialBtn: document.getElementById('modeSerialBtn'),
  classicControls: document.getElementById('classicControls'),
  bridgeControls: document.getElementById('bridgeControls'),
  bleControls: document.getElementById('bleControls'),
  serialControls: document.getElementById('serialControls'),

  btDeviceSelect: document.getElementById('btDeviceSelect'),
  refreshBtBtn: document.getElementById('refreshBtBtn'),
  pairBtBtn: document.getElementById('pairBtBtn'),
  connectClassicBtn: document.getElementById('connectClassicBtn'),
  disconnectClassicBtn: document.getElementById('disconnectClassicBtn'),
  portSelect: document.getElementById('portSelect'),
  refreshPortsBtn: document.getElementById('refreshPortsBtn'),
  connectBridgeBtn: document.getElementById('connectBridgeBtn'),
  connectBleBtn: document.getElementById('connectBleBtn'),
  disconnectBleBtn: document.getElementById('disconnectBleBtn'),
  connectSerialBtn: document.getElementById('connectSerialBtn'),
  disconnectSerialBtn: document.getElementById('disconnectSerialBtn'),

  brightnessRange: document.getElementById('brightnessRange'),
  brightnessValue: document.getElementById('brightnessValue'),
  speedRange: document.getElementById('speedRange'),
  speedValue: document.getElementById('speedValue'),

  colorPicker: document.getElementById('colorPicker'),
  redRange: document.getElementById('redRange'),
  redValue: document.getElementById('redValue'),
  greenRange: document.getElementById('greenRange'),
  greenValue: document.getElementById('greenValue'),
  blueRange: document.getElementById('blueRange'),
  blueValue: document.getElementById('blueValue'),

  polarityBtn: document.getElementById('polarityBtn'),
  saveEepromBtn: document.getElementById('saveEepromBtn'),
  modeCards: [...document.querySelectorAll('.mode-card')],
  presetChips: [...document.querySelectorAll('.preset-chip')],
};

let bridgeEventSource = null;
let bleDevice = null;
let bleTxChar = null;
let serialPort = null;
let serialWriter = null;
let serialReader = null;
let lineBuffer = '';
let sendTimer = null;
let pendingCommands = new Map();

function syncRangeCss(input) {
  input.style.setProperty('--attr-min', input.min || '0');
  input.style.setProperty('--attr-max', input.max || '100');
  input.style.setProperty('--control-value', input.value);
}

function rgbToHex(r, g, b) {
  return (
    '#' +
    [r, g, b]
      .map((n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0'))
      .join('')
  );
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function setStatus(message, statusKind = 'idle', badgeText = null) {
  els.statusText.textContent = message;
  els.connIndicator.classList.remove('is-online', 'is-error');
  if (statusKind === 'online') els.connIndicator.classList.add('is-online');
  if (statusKind === 'error') els.connIndicator.classList.add('is-error');
  if (badgeText !== null) els.transportBadge.textContent = badgeText;
}

function renderState() {
  const isOn = Boolean(state.power);
  els.powerBtn.setAttribute('aria-pressed', String(isOn));
  els.powerBtnText.textContent = isOn ? 'Lights On' : 'Lights Off';

  els.activeModeLabel.textContent = state.mode;
  els.modeCards.forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === state.mode));
  });

  els.brightnessRange.value = String(state.brightness);
  const brightPct = `${Math.round((state.brightness / 255) * 100)}%`;
  els.brightnessValue.textContent = brightPct;
  els.brightnessRange.setAttribute('aria-valuetext', brightPct);
  syncRangeCss(els.brightnessRange);

  els.speedRange.value = String(state.speed);
  const speedPct = `${state.speed}%`;
  els.speedValue.textContent = speedPct;
  els.speedRange.setAttribute('aria-valuetext', speedPct);
  syncRangeCss(els.speedRange);

  els.redRange.value = String(state.r);
  els.redValue.textContent = String(state.r);
  syncRangeCss(els.redRange);

  els.greenRange.value = String(state.g);
  els.greenValue.textContent = String(state.g);
  syncRangeCss(els.greenRange);

  els.blueRange.value = String(state.b);
  els.blueValue.textContent = String(state.b);
  syncRangeCss(els.blueRange);

  els.colorPicker.value = rgbToHex(state.r, state.g, state.b);
  els.rgbReadout.textContent = `${state.r}, ${state.g}, ${state.b}`;

  const glowColor = isOn
    ? `rgb(${state.r} ${state.g} ${state.b})`
    : 'rgb(70 80 75)';
  document.documentElement.style.setProperty('--tree-glow', glowColor);

  const isDirect = state.invertPwm === 1;
  els.polarityBtn.setAttribute('aria-pressed', String(isDirect));
  els.polarityBtn.textContent = isDirect
    ? 'Output: Direct Common-Anode (Active-LOW)'
    : 'Output: MOSFET / Transistor (Active-HIGH)';
}

function parseArduinoLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('OK:')) return;

  const payload = trimmed.slice(3);
  const parts = payload.split(',');
  // Format: P=1,M=YULE,C=255,145,25,B=210,S=45,I=1,BT=0
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part.startsWith('P=')) state.power = Number(part.slice(2)) ? 1 : 0;
    else if (part.startsWith('M=')) state.mode = part.slice(2);
    else if (part.startsWith('C=')) {
      const r = Number(part.slice(2));
      const g = Number(parts[i + 1]);
      const b = Number(parts[i + 2]);
      if ([r, g, b].every((n) => Number.isFinite(n))) {
        state.r = r;
        state.g = g;
        state.b = b;
        i += 2;
      }
    } else if (part.startsWith('B=')) state.brightness = Number(part.slice(2));
    else if (part.startsWith('S=')) state.speed = Number(part.slice(2));
    else if (part.startsWith('I=')) state.invertPwm = Number(part.slice(2)) ? 1 : 0;
  }
  renderState();
}

function appendIncomingText(chunk) {
  lineBuffer += chunk;
  const lines = lineBuffer.split(/\r?\n/);
  lineBuffer = lines.pop() ?? '';
  lines.forEach(parseArduinoLine);
}

async function transmitRaw(command) {
  const line = `${command.trim()}\n`;

  if (state.transport === 'classic') {
    if (!hasAndroidBt) {
      throw new Error('Bluetooth Classic bridge requires the Android app.');
    }
    const ok = window.AndroidBT.send(line);
    if (!ok) throw new Error('Bluetooth device is not connected.');
    return;
  }

  if (state.transport === 'bridge') {
    const res = await fetch('/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd: command.trim() }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Bridge send failed');
    }
    return;
  }

  if (state.transport === 'ble') {
    if (!bleTxChar) throw new Error('BLE device is not connected.');
    const encoded = new TextEncoder().encode(line);
    if (bleTxChar.properties.writeWithoutResponse) {
      await bleTxChar.writeValueWithoutResponse(encoded);
    } else {
      await bleTxChar.writeValue(encoded);
    }
    return;
  }

  if (state.transport === 'serial') {
    if (!serialWriter) throw new Error('Serial port is not connected.');
    await serialWriter.write(new TextEncoder().encode(line));
  }
}

function queueCommand(key, command, immediate = false) {
  if (immediate) {
    pendingCommands.delete(key);
    transmitRaw(command).catch((err) => {
      setStatus(err.message, 'error');
    });
    return;
  }

  pendingCommands.set(key, command);
  if (sendTimer) return;
  sendTimer = setTimeout(async () => {
    sendTimer = null;
    const batch = [...pendingCommands.values()];
    pendingCommands.clear();
    for (const cmd of batch) {
      try {
        await transmitRaw(cmd);
      } catch (err) {
        setStatus(err.message, 'error');
        break;
      }
    }
  }, 55);
}

function switchTransport(nextTransport) {
  state.transport = nextTransport;
  els.modeClassicBtn.setAttribute('aria-pressed', String(nextTransport === 'classic'));
  els.modeBridgeBtn.setAttribute('aria-pressed', String(nextTransport === 'bridge'));
  els.modeBleBtn.setAttribute('aria-pressed', String(nextTransport === 'ble'));
  els.modeSerialBtn.setAttribute('aria-pressed', String(nextTransport === 'serial'));

  els.classicControls.hidden = nextTransport !== 'classic';
  els.bridgeControls.hidden = nextTransport !== 'bridge';
  els.bleControls.hidden = nextTransport !== 'ble';
  els.serialControls.hidden = nextTransport !== 'serial';
}

// --- 0. Android App Bluetooth Classic (SPP) transport ---
function refreshClassicDevices() {
  if (!hasAndroidBt) return;
  if (!window.AndroidBT.hasPermission()) {
    setStatus('Grant Bluetooth permission to list paired HC-05 devices.', 'idle', 'Permission Needed');
    window.AndroidBT.requestPermission();
    return;
  }

  let data;
  try {
    data = JSON.parse(window.AndroidBT.getPairedDevicesJson());
  } catch {
    setStatus('Could not read paired Bluetooth devices.', 'error');
    return;
  }

  els.btDeviceSelect.replaceChildren();
  if (!data.enabled) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Turn on phone Bluetooth and tap Refresh';
    els.btDeviceSelect.appendChild(opt);
    setStatus('Phone Bluetooth is turned off.', 'error', 'BT Off');
    return;
  }

  const devices = data.devices || [];
  if (devices.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No paired devices — tap BT Settings to pair HC-05';
    els.btDeviceSelect.appendChild(opt);
    setStatus('Pair your HC-05 (PIN 1234 or 0000) in Android Bluetooth Settings first.', 'idle', 'Not Paired');
    return;
  }

  for (const dev of devices) {
    const opt = document.createElement('option');
    opt.value = dev.address;
    opt.textContent = `${dev.name || 'Unnamed'} (${dev.address})`;
    els.btDeviceSelect.appendChild(opt);
  }
  setStatus('Select your HC-05 device and tap Connect.', 'idle', 'Ready');
}

function connectClassic() {
  if (!hasAndroidBt) return;
  if (!window.AndroidBT.hasPermission()) {
    window.AndroidBT.requestPermission();
    return;
  }
  const address = els.btDeviceSelect.value;
  if (!address) {
    setStatus('Choose a paired Bluetooth device first (or tap BT Settings to pair HC-05).', 'error');
    return;
  }
  const label = els.btDeviceSelect.selectedOptions[0]?.textContent || address;
  setStatus(`Connecting to ${label}...`, 'idle', 'Connecting...');
  window.AndroidBT.connect(address);
}

function disconnectClassic() {
  if (hasAndroidBt) {
    window.AndroidBT.disconnect();
  }
}

window.__onAndroidBtPermission = (granted) => {
  if (granted) {
    refreshClassicDevices();
  } else {
    setStatus('Bluetooth permission denied — allow Nearby Devices in Android settings.', 'error', 'No Permission');
  }
};

window.__onAndroidBtLine = (line) => {
  parseArduinoLine(line);
};

window.__onAndroidBtStatus = (connected, name, address, errorMessage) => {
  state.connected = Boolean(connected);
  els.connectClassicBtn.hidden = state.connected;
  els.disconnectClassicBtn.hidden = !state.connected;
  if (state.connected) {
    setStatus(`Connected to ${name || address}`, 'online', `BT: ${name || 'Connected'}`);
    transmitRaw('STATUS').catch(() => {});
  } else if (errorMessage) {
    setStatus(errorMessage, 'error', 'Disconnected');
  } else {
    setStatus('Bluetooth disconnected.', 'idle', 'Disconnected');
  }
};

// --- 1. Wi-Fi Bridge transport ---
function startBridgeEvents() {
  if (bridgeEventSource) bridgeEventSource.close();
  bridgeEventSource = new EventSource('/api/events');
  bridgeEventSource.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.line) parseArduinoLine(msg.line);
      if (msg.status) {
        state.connected = Boolean(msg.status.connected);
        if (state.connected) {
          setStatus(
            `Connected via Bridge (${msg.status.port})`,
            'online',
            `Bridge: ${msg.status.port}`
          );
        } else {
          setStatus('Bridge ready — select a COM port and tap Connect.', 'idle', 'Bridge Idle');
        }
      }
    } catch {
      // Ignore malformed SSE heartbeats
    }
  };
  bridgeEventSource.onerror = () => {
    if (state.transport === 'bridge') {
      setStatus('Waiting for bridge server...', 'error', 'No Bridge');
    }
  };
}

async function refreshBridgePorts() {
  try {
    const res = await fetch('/api/ports');
    if (!res.ok) throw new Error('Bridge server not reachable');
    const data = await res.json();

    els.portSelect.replaceChildren();
    if (!data.ports || data.ports.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No COM ports found';
      els.portSelect.appendChild(opt);
    } else {
      for (const p of data.ports) {
        const opt = document.createElement('option');
        opt.value = p.port;
        opt.textContent = p.label ? `${p.port} — ${p.label}` : p.port;
        if (data.connectedPort && data.connectedPort === p.port) {
          opt.selected = true;
        }
        els.portSelect.appendChild(opt);
      }
    }

    if (data.connected) {
      state.connected = true;
      setStatus(`Connected via Bridge (${data.connectedPort})`, 'online', `Bridge: ${data.connectedPort}`);
      if (data.lastLine) parseArduinoLine(data.lastLine);
    } else {
      setStatus('Bridge found — choose Arduino USB or Bluetooth COM port and tap Connect.', 'idle', 'Bridge Ready');
    }
  } catch {
    els.portSelect.replaceChildren();
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Bridge offline (start bridge/server.py)';
    els.portSelect.appendChild(opt);
    setStatus(
      'Not served by bridge. Run python bridge/server.py on your PC to connect to HC-05/USB.',
      'idle',
      'Standalone'
    );
  }
}

async function connectBridge() {
  const port = els.portSelect.value;
  if (!port) {
    setStatus('Select a COM port first.', 'error');
    return;
  }
  setStatus(`Connecting to ${port}...`, 'idle', 'Connecting...');
  try {
    const res = await fetch('/api/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ port }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to open port');
    state.connected = true;
    setStatus(`Connected via Bridge (${data.port})`, 'online', `Bridge: ${data.port}`);
    if (data.lastLine) parseArduinoLine(data.lastLine);
  } catch (err) {
    state.connected = false;
    setStatus(err.message, 'error', 'Connect Failed');
  }
}

// --- 2. Web Bluetooth (BLE) transport ---
async function connectBle() {
  if (!('bluetooth' in navigator)) {
    setStatus('Web Bluetooth is not supported in this browser. Use Android Chrome or Wi-Fi Bridge.', 'error');
    return;
  }
  try {
    setStatus('Scanning for BLE UART devices...', 'idle', 'BLE Scanning');
    bleDevice = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: BLE_SERVICES.map((s) => s.service),
    });

    bleDevice.addEventListener('gattserverdisconnected', () => {
      bleTxChar = null;
      state.connected = false;
      els.connectBleBtn.hidden = false;
      els.disconnectBleBtn.hidden = true;
      setStatus('BLE device disconnected.', 'idle', 'Disconnected');
    });

    const server = await bleDevice.gatt.connect();
    let matched = null;
    for (const profile of BLE_SERVICES) {
      try {
        const svc = await server.getPrimaryService(profile.service);
        const tx = await svc.getCharacteristic(profile.tx);
        const rx = profile.rx === profile.tx ? tx : await svc.getCharacteristic(profile.rx);
        matched = { tx, rx };
        break;
      } catch {
        // Try next BLE UART UUID profile
      }
    }

    if (!matched) {
      bleDevice.gatt.disconnect();
      throw new Error('Connected BLE device does not expose a 0xFFE0 or Nordic UART serial service.');
    }

    bleTxChar = matched.tx;
    await matched.rx.startNotifications();
    matched.rx.addEventListener('characteristicvaluechanged', (ev) => {
      const text = new TextDecoder().decode(ev.target.value);
      appendIncomingText(text);
    });

    state.connected = true;
    els.connectBleBtn.hidden = true;
    els.disconnectBleBtn.hidden = false;
    setStatus(`Connected via BLE: ${bleDevice.name || 'Unnamed device'}`, 'online', 'BLE Connected');
    await transmitRaw('STATUS');
  } catch (err) {
    if (err.name === 'NotFoundError') {
      setStatus(
        'No BLE device selected. Reminder: BC417/HC-05 is Classic Bluetooth — use Wi-Fi Bridge instead.',
        'idle',
        'BLE Canceled'
      );
      return;
    }
    setStatus(err.message || 'BLE connection failed.', 'error', 'BLE Error');
  }
}

function disconnectBle() {
  if (bleDevice?.gatt?.connected) {
    bleDevice.gatt.disconnect();
  }
}

// --- 3. Web Serial (Desktop Chrome) transport ---
async function connectSerial() {
  if (!('serial' in navigator)) {
    setStatus('Web Serial requires desktop Chrome/Edge. On Android, use Wi-Fi Bridge.', 'error');
    return;
  }
  try {
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: 9600 });
    serialWriter = serialPort.writable.getWriter();
    state.connected = true;
    els.connectSerialBtn.hidden = true;
    els.disconnectSerialBtn.hidden = false;
    setStatus('Connected via Web Serial (9600 baud).', 'online', 'Serial Open');

    const decoder = new TextDecoderStream();
    serialPort.readable.pipeTo(decoder.writable).catch(() => {});
    serialReader = decoder.readable.getReader();

    (async () => {
      try {
        while (true) {
          const { value, done } = await serialReader.read();
          if (done) break;
          if (value) appendIncomingText(value);
        }
      } catch {
        // Port closed
      }
    })();

    setTimeout(() => transmitRaw('STATUS').catch(() => {}), 1800);
  } catch (err) {
    setStatus(err.message || 'Serial connection failed.', 'error', 'Serial Error');
  }
}

async function disconnectSerial() {
  try {
    if (serialReader) await serialReader.cancel();
    if (serialWriter) serialWriter.releaseLock();
    if (serialPort) await serialPort.close();
  } catch {
    // Ignore close errors
  } finally {
    serialPort = null;
    serialWriter = null;
    serialReader = null;
    state.connected = false;
    els.connectSerialBtn.hidden = false;
    els.disconnectSerialBtn.hidden = true;
    setStatus('Serial port closed.', 'idle', 'Disconnected');
  }
}

// --- UI Event wiring ---
els.modeClassicBtn.addEventListener('click', () => switchTransport('classic'));
els.modeBridgeBtn.addEventListener('click', () => switchTransport('bridge'));
els.modeBleBtn.addEventListener('click', () => switchTransport('ble'));
els.modeSerialBtn.addEventListener('click', () => switchTransport('serial'));

els.refreshBtBtn.addEventListener('click', refreshClassicDevices);
els.pairBtBtn.addEventListener('click', () => hasAndroidBt && window.AndroidBT.openBluetoothSettings());
els.connectClassicBtn.addEventListener('click', connectClassic);
els.disconnectClassicBtn.addEventListener('click', disconnectClassic);

els.refreshPortsBtn.addEventListener('click', refreshBridgePorts);
els.connectBridgeBtn.addEventListener('click', connectBridge);
els.connectBleBtn.addEventListener('click', connectBle);
els.disconnectBleBtn.addEventListener('click', disconnectBle);
els.connectSerialBtn.addEventListener('click', connectSerial);
els.disconnectSerialBtn.addEventListener('click', disconnectSerial);

els.powerBtn.addEventListener('click', () => {
  state.power = state.power ? 0 : 1;
  renderState();
  queueCommand('power', `P:${state.power}`, true);
});

els.modeCards.forEach((btn) => {
  btn.addEventListener('click', () => {
    state.mode = btn.dataset.mode;
    state.power = 1;
    renderState();
    queueCommand('mode', `M:${state.mode}`, true);
  });
});

els.brightnessRange.addEventListener('input', () => {
  state.brightness = Number(els.brightnessRange.value);
  renderState();
  queueCommand('brightness', `B:${state.brightness}`);
});

els.speedRange.addEventListener('input', () => {
  state.speed = Number(els.speedRange.value);
  renderState();
  queueCommand('speed', `S:${state.speed}`);
});

function applyColorChange(r, g, b, immediate = false) {
  state.r = r;
  state.g = g;
  state.b = b;
  state.power = 1;
  if (state.mode !== 'BREATHE' && state.mode !== 'TWINKLE') {
    state.mode = 'SOLID';
    renderState();
    queueCommand('color', `C:${r},${g},${b}`, immediate);
  } else {
    renderState();
    queueCommand('tint', `T:${r},${g},${b}`, immediate);
  }
}

els.colorPicker.addEventListener('input', () => {
  const { r, g, b } = hexToRgb(els.colorPicker.value);
  applyColorChange(r, g, b);
});

els.presetChips.forEach((chip) => {
  chip.addEventListener('click', () => {
    const [r, g, b] = chip.dataset.rgb.split(',').map(Number);
    applyColorChange(r, g, b, true);
  });
});

[els.redRange, els.greenRange, els.blueRange].forEach((slider) => {
  slider.addEventListener('input', () => {
    applyColorChange(
      Number(els.redRange.value),
      Number(els.greenRange.value),
      Number(els.blueRange.value)
    );
  });
});

els.polarityBtn.addEventListener('click', () => {
  state.invertPwm = state.invertPwm ? 0 : 1;
  renderState();
  queueCommand('invert', `I:${state.invertPwm}`, true);
});

els.saveEepromBtn.addEventListener('click', () => {
  queueCommand('save', 'SAVE', true);
  setStatus('Saved current settings as Arduino startup defaults.', 'online');
});

// Initialize UI
renderState();
if (hasAndroidBt) {
  els.modeClassicBtn.hidden = false;
  els.modeSerialBtn.hidden = true;
  els.modeBridgeBtn.hidden = true;
  switchTransport('classic');
  refreshClassicDevices();
} else if (location.protocol.startsWith('http')) {
  switchTransport('bridge');
  refreshBridgePorts();
  startBridgeEvents();
} else {
  switchTransport('bridge');
  setStatus(
    'Opened as local file — start bridge/server.py or switch to BLE/Serial.',
    'idle',
    'Local File'
  );
}
