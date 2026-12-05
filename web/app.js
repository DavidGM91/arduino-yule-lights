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
  presetChips: [...document.querySelectorAll('#viewControls .preset-chip[data-rgb]')],

  navControls: document.getElementById('navControls'),
  navSequences: document.getElementById('navSequences'),
  viewControls: document.getElementById('viewControls'),
  viewSequences: document.getElementById('viewSequences'),

  seqSelect: document.getElementById('seqSelect'),
  seqCountBadge: document.getElementById('seqCountBadge'),
  newSeqBtn: document.getElementById('newSeqBtn'),
  dupSeqBtn: document.getElementById('dupSeqBtn'),
  delSeqBtn: document.getElementById('delSeqBtn'),
  seqNameInput: document.getElementById('seqNameInput'),
  seqLoopBtn: document.getElementById('seqLoopBtn'),
  seqTotalTime: document.getElementById('seqTotalTime'),
  seqTimeline: document.getElementById('seqTimeline'),
  previewSeqBtn: document.getElementById('previewSeqBtn'),
  sendSeqBtn: document.getElementById('sendSeqBtn'),
  syncAllSeqBtn: document.getElementById('syncAllSeqBtn'),
  saveSeqTreeBtn: document.getElementById('saveSeqTreeBtn'),
  loadSeqTreeBtn: document.getElementById('loadSeqTreeBtn'),
  addStepBtn: document.getElementById('addStepBtn'),
  quickAddBtns: [...document.querySelectorAll('.quick-add-btn')],
  seqReorderStatus: document.getElementById('seqReorderStatus'),
  seqStepList: document.getElementById('seqStepList'),
  seqEmptyMsg: document.getElementById('seqEmptyMsg'),

  stepDialog: document.getElementById('stepDialog'),
  stepDialogTitle: document.getElementById('stepDialogTitle'),
  stepForm: document.getElementById('stepForm'),
  closeDialogBtn: document.getElementById('closeDialogBtn'),
  opCards: [...document.querySelectorAll('.op-card')],
  stepColorSection: document.getElementById('stepColorSection'),
  stepRgbLabel: document.getElementById('stepRgbLabel'),
  chRBtn: document.getElementById('chRBtn'),
  chGBtn: document.getElementById('chGBtn'),
  chBBtn: document.getElementById('chBBtn'),
  stepColorPicker: document.getElementById('stepColorPicker'),
  stepPresets: [...document.querySelectorAll('.step-preset')],
  stepDurationSection: document.getElementById('stepDurationSection'),
  stepDurationInput: document.getElementById('stepDurationInput'),
  durChips: [...document.querySelectorAll('.dur-chip')],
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
  if (trimmed.startsWith('SEQ:')) {
    const loopMatch = /LOOP=([01])/.exec(trimmed);
    incomingSeqBuffer = {
      loop: loopMatch ? loopMatch[1] === '1' : true,
      steps: [],
    };
    return;
  }
  if (trimmed.startsWith('SEQSTEP:') && incomingSeqBuffer) {
    const parts = trimmed.slice(8).split(',');
    if (parts.length >= 6) {
      incomingSeqBuffer.steps.push({
        id: nextStepUid(),
        op: parts[1].trim(),
        r: Number(parts[2]),
        g: Number(parts[3]),
        b: Number(parts[4]),
        ds: Number(parts[5]),
      });
    }
    return;
  }
  if (trimmed === 'SEQEND' && incomingSeqBuffer) {
    importArduinoSequence(incomingSeqBuffer);
    incomingSeqBuffer = null;
    return;
  }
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
  }, 95);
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
  stopPreview();
  state.power = state.power ? 0 : 1;
  renderState();
  queueCommand('power', `P:${state.power}`, true);
});

els.modeCards.forEach((btn) => {
  btn.addEventListener('click', () => {
    stopPreview();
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

// ============================================================
// View Switching & Sequence Builder
// ============================================================
const MAX_SEQ_STEPS = 60;
const MAX_CUSTOM_SLOTS = 6;
const SEQ_STORAGE_KEY = 'yule_tree_sequences_v1';
const OP_META = {
  S: { name: 'Set', needsColor: true, needsDuration: false },
  H: { name: 'Hold', needsColor: false, needsDuration: true },
  C: { name: 'Change To', needsColor: true, needsDuration: true },
  B: { name: 'Breathe', needsColor: true, needsDuration: true },
  K: { name: 'Sparkle', needsColor: true, needsDuration: true },
  F: { name: 'Flicker', needsColor: true, needsDuration: true },
};

let uidCounter = 1;
function nextStepUid() {
  uidCounter += 1;
  return `st_${Date.now()}_${uidCounter}`;
}

let incomingSeqBuffer = null;
let previewRaf = null;
let previewStartMs = 0;

function defaultSequences() {
  return [
    {
      id: 'gb-rgb-demo',
      name: 'GB to RGB Cycle',
      loop: true,
      steps: [
        { id: nextStepUid(), op: 'S', r: 0, g: 255, b: 255, ds: 0 },
        { id: nextStepUid(), op: 'H', r: 0, g: 0, b: 0, ds: 30 },
        { id: nextStepUid(), op: 'C', r: 255, g: 255, b: 255, ds: 20 },
        { id: nextStepUid(), op: 'H', r: 0, g: 0, b: 0, ds: 30 },
        { id: nextStepUid(), op: 'C', r: 0, g: 255, b: 255, ds: 20 },
      ],
    },
    {
      id: 'yule-hearth',
      name: 'Yule Hearth & Pine',
      loop: true,
      steps: [
        { id: nextStepUid(), op: 'S', r: 255, g: 145, b: 25, ds: 0 },
        { id: nextStepUid(), op: 'F', r: 255, g: 130, b: 18, ds: 40 },
        { id: nextStepUid(), op: 'C', r: 18, g: 195, b: 48, ds: 25 },
        { id: nextStepUid(), op: 'K', r: 18, g: 195, b: 48, ds: 40 },
        { id: nextStepUid(), op: 'C', r: 230, g: 20, b: 24, ds: 25 },
        { id: nextStepUid(), op: 'B', r: 230, g: 20, b: 24, ds: 40 },
        { id: nextStepUid(), op: 'C', r: 255, g: 145, b: 25, ds: 20 },
      ],
    },
    {
      id: 'winter-aurora',
      name: 'Winter Aurora Drift',
      loop: true,
      steps: [
        { id: nextStepUid(), op: 'S', r: 18, g: 195, b: 48, ds: 0 },
        { id: nextStepUid(), op: 'C', r: 0, g: 255, b: 255, ds: 30 },
        { id: nextStepUid(), op: 'H', r: 0, g: 0, b: 0, ds: 20 },
        { id: nextStepUid(), op: 'C', r: 40, g: 110, b: 255, ds: 30 },
        { id: nextStepUid(), op: 'K', r: 165, g: 45, b: 245, ds: 40 },
        { id: nextStepUid(), op: 'C', r: 18, g: 195, b: 48, ds: 30 },
      ],
    },
  ];
}

function loadSequenceLibrary() {
  try {
    const raw = localStorage.getItem(SEQ_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.sequences) && parsed.sequences.length > 0) {
        parsed.sequences.forEach((seq) => {
          seq.steps = (seq.steps || []).map((st) => ({
            ...st,
            id: st.id || nextStepUid(),
          }));
        });
        return {
          activeId: parsed.activeId || parsed.sequences[0].id,
          sequences: parsed.sequences,
        };
      }
    }
  } catch {
    // Ignore storage read errors
  }
  const initial = defaultSequences();
  return { activeId: initial[0].id, sequences: initial };
}

const seqStore = loadSequenceLibrary();

function saveSequenceLibrary() {
  try {
    localStorage.setItem(SEQ_STORAGE_KEY, JSON.stringify(seqStore));
  } catch {
    // Ignore quota errors
  }
}

function getActiveSequence() {
  return (
    seqStore.sequences.find((s) => s.id === seqStore.activeId) ||
    seqStore.sequences[0]
  );
}

function formatColorName(r, g, b) {
  if (r === 255 && g === 0 && b === 0) return 'R (255, 0, 0)';
  if (r === 0 && g === 255 && b === 0) return 'G (0, 255, 0)';
  if (r === 0 && g === 0 && b === 255) return 'B (0, 0, 255)';
  if (r === 255 && g === 255 && b === 0) return 'RG (255, 255, 0)';
  if (r === 0 && g === 255 && b === 255) return 'GB (0, 255, 255)';
  if (r === 255 && g === 0 && b === 255) return 'RB (255, 0, 255)';
  if (r === 255 && g === 255 && b === 255) return 'RGB (255, 255, 255)';
  if (r === 0 && g === 0 && b === 0) return 'Off (0, 0, 0)';
  return `rgb(${r}, ${g}, ${b})`;
}

function formatStepSummary(step, prevColor) {
  const meta = OP_META[step.op] || OP_META.S;
  const sec = `${(step.ds / 10).toFixed(1)}s`;
  if (step.op === 'S') {
    return {
      title: `Set(${formatColorName(step.r, step.g, step.b).split(' ')[0]})`,
      detail: `${formatColorName(step.r, step.g, step.b)} · Instant`,
      swatchBg: `rgb(${step.r} ${step.g} ${step.b})`,
      isHold: false,
    };
  }
  if (step.op === 'H') {
    return {
      title: `Hold(${sec})`,
      detail: `Keep current color for ${sec}`,
      swatchBg: `rgb(${prevColor.r} ${prevColor.g} ${prevColor.b})`,
      isHold: true,
    };
  }
  return {
    title: `${meta.name}(${formatColorName(step.r, step.g, step.b).split(' ')[0]}, ${sec})`,
    detail: `${formatColorName(step.r, step.g, step.b)} · ${sec}`,
    swatchBg:
      step.op === 'C'
        ? `linear-gradient(135deg, rgb(${prevColor.r} ${prevColor.g} ${prevColor.b}), rgb(${step.r} ${step.g} ${step.b}))`
        : `rgb(${step.r} ${step.g} ${step.b})`,
    isHold: false,
  };
}

function renderSequenceSelect() {
  const active = getActiveSequence();
  els.seqSelect.replaceChildren();
  for (const seq of seqStore.sequences) {
    const opt = document.createElement('option');
    opt.value = seq.id;
    opt.textContent = `${seq.name} (${seq.steps.length})`;
    opt.selected = seq.id === active.id;
    els.seqSelect.appendChild(opt);
  }
  els.seqNameInput.value = active.name;
  els.seqLoopBtn.setAttribute('aria-pressed', String(Boolean(active.loop)));
  els.seqLoopBtn.textContent = active.loop ? 'Loop: On' : 'Loop: Off';
  els.delSeqBtn.disabled = seqStore.sequences.length <= 1;
}

function renderTimeline() {
  const seq = getActiveSequence();
  const totalDs = seq.steps.reduce((sum, st) => sum + (st.op === 'S' ? 0 : st.ds), 0);
  els.seqTotalTime.textContent = `${(totalDs / 10).toFixed(1)}s total`;
  els.seqCountBadge.textContent = `${seq.steps.length} / ${MAX_SEQ_STEPS} steps`;

  els.seqTimeline.replaceChildren();
  let cur = { r: 255, g: 145, b: 25 };

  for (const st of seq.steps) {
    const seg = document.createElement('div');
    seg.className = 'seq-seg';
    const weight = st.op === 'S' ? 3 : Math.max(4, st.ds);
    seg.style.flex = `${weight} 1 0px`;

    if (st.op === 'S') {
      cur = { r: st.r, g: st.g, b: st.b };
      seg.style.background = `rgb(${cur.r} ${cur.g} ${cur.b})`;
    } else if (st.op === 'H') {
      seg.style.background = `rgb(${cur.r} ${cur.g} ${cur.b})`;
    } else if (st.op === 'C') {
      seg.style.background = `linear-gradient(90deg, rgb(${cur.r} ${cur.g} ${cur.b}), rgb(${st.r} ${st.g} ${st.b}))`;
      cur = { r: st.r, g: st.g, b: st.b };
    } else {
      seg.style.background = `repeating-linear-gradient(90deg, rgb(${st.r} ${st.g} ${st.b}) 0 8px, rgb(${Math.round(st.r * 0.45)} ${Math.round(st.g * 0.45)} ${Math.round(st.b * 0.45)}) 8px 14px)`;
      cur = { r: st.r, g: st.g, b: st.b };
    }
    els.seqTimeline.appendChild(seg);
  }
}

function updateStepCardElement(li, step, index, total, prevColor) {
  li.dataset.stepId = step.id;
  const info = formatStepSummary(step, prevColor);
  li.querySelector('.step-num').textContent = String(index + 1);
  const swatch = li.querySelector('.step-swatch');
  swatch.classList.toggle('is-hold', info.isHold);
  swatch.style.background = info.swatchBg;
  li.querySelector('.step-title').textContent = info.title;
  li.querySelector('.step-meta').textContent = info.detail;

  const upBtn = li.querySelector('.btn-up');
  const downBtn = li.querySelector('.btn-down');
  upBtn.disabled = index === 0;
  downBtn.disabled = index === total - 1;
}

function createStepCardElement(step, index, total, prevColor) {
  const li = document.createElement('li');
  li.className = 'seq-step-card';
  li.dataset.stepId = step.id;

  const main = document.createElement('div');
  main.className = 'seq-step-main';

  const num = document.createElement('span');
  num.className = 'step-num';

  const swatch = document.createElement('span');
  swatch.className = 'step-swatch';
  swatch.setAttribute('aria-hidden', 'true');

  const textWrap = document.createElement('div');
  textWrap.className = 'step-info';
  const title = document.createElement('span');
  title.className = 'step-title';
  const meta = document.createElement('span');
  meta.className = 'step-meta';
  textWrap.append(title, meta);

  main.append(num, swatch, textWrap);

  const actions = document.createElement('div');
  actions.className = 'step-actions';

  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'icon-action btn-edit';
  editBtn.textContent = 'Edit';

  const upBtn = document.createElement('button');
  upBtn.type = 'button';
  upBtn.className = 'icon-action btn-up';
  upBtn.setAttribute('aria-label', 'Move step up');
  upBtn.textContent = '\u2191';

  const downBtn = document.createElement('button');
  downBtn.type = 'button';
  downBtn.className = 'icon-action btn-down';
  downBtn.setAttribute('aria-label', 'Move step down');
  downBtn.textContent = '\u2193';

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'icon-action is-danger btn-del';
  delBtn.setAttribute('aria-label', 'Delete step');
  delBtn.textContent = '\u2715';

  actions.append(editBtn, upBtn, downBtn, delBtn);
  li.append(main, actions);

  editBtn.addEventListener('click', () => {
    const seq = getActiveSequence();
    const idx = seq.steps.findIndex((s) => s.id === step.id);
    if (idx !== -1) openStepDialog(idx, seq.steps[idx]);
  });

  upBtn.addEventListener('click', () => moveStepById(step.id, -1));
  downBtn.addEventListener('click', () => moveStepById(step.id, 1));
  delBtn.addEventListener('click', () => deleteStepById(step.id));

  updateStepCardElement(li, step, index, total, prevColor);
  return li;
}

function renderSequenceSteps() {
  const seq = getActiveSequence();
  els.seqEmptyMsg.hidden = seq.steps.length > 0;

  const existingById = new Map(
    [...els.seqStepList.children].map((node) => [node.dataset.stepId, node])
  );

  const move = Object.hasOwn(Element.prototype, 'moveBefore')
    ? (node) => els.seqStepList.moveBefore(node, null)
    : (node) => els.seqStepList.append(node);

  const keepIds = new Set(seq.steps.map((s) => s.id));
  for (const [id, node] of existingById.entries()) {
    if (!keepIds.has(id)) node.remove();
  }

  let prevColor = { r: 0, g: 0, b: 0 };
  seq.steps.forEach((step, idx) => {
    let li = existingById.get(step.id);
    if (!li) {
      li = createStepCardElement(step, idx, seq.steps.length, prevColor);
      els.seqStepList.append(li);
    } else {
      updateStepCardElement(li, step, idx, seq.steps.length, prevColor);
      move(li);
    }
    if (step.op !== 'H') {
      prevColor = { r: step.r, g: step.g, b: step.b };
    }
  });

  renderTimeline();
  renderSequenceSelect();
  saveSequenceLibrary();
}

function moveStepById(stepId, delta) {
  const seq = getActiveSequence();
  const idx = seq.steps.findIndex((s) => s.id === stepId);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= seq.steps.length) return;

  const [item] = seq.steps.splice(idx, 1);
  seq.steps.splice(target, 0, item);
  renderSequenceSteps();
  els.seqReorderStatus.textContent = `Moved step to position ${target + 1} of ${seq.steps.length}`;
}

function deleteStepById(stepId) {
  const seq = getActiveSequence();
  const idx = seq.steps.findIndex((s) => s.id === stepId);
  if (idx < 0) return;
  seq.steps.splice(idx, 1);
  renderSequenceSteps();
  els.seqReorderStatus.textContent = `Deleted step, ${seq.steps.length} remaining`;
}

// --- Step Editor Dialog ---
let editingStepIndex = null;
const draftStep = { op: 'S', r: 0, g: 255, b: 255, ds: 30 };

function syncDialogUi() {
  const meta = OP_META[draftStep.op] || OP_META.S;
  els.opCards.forEach((btn) => {
    btn.setAttribute('aria-pressed', String(btn.dataset.op === draftStep.op));
  });
  els.stepColorSection.hidden = !meta.needsColor;
  els.stepDurationSection.hidden = !meta.needsDuration;

  els.chRBtn.setAttribute('aria-pressed', String(draftStep.r > 0));
  els.chGBtn.setAttribute('aria-pressed', String(draftStep.g > 0));
  els.chBBtn.setAttribute('aria-pressed', String(draftStep.b > 0));
  els.stepColorPicker.value = rgbToHex(draftStep.r, draftStep.g, draftStep.b);
  els.stepRgbLabel.textContent = formatColorName(draftStep.r, draftStep.g, draftStep.b);

  if (meta.needsDuration) {
    els.stepDurationInput.value = (Math.max(1, draftStep.ds) / 10).toFixed(1);
    els.stepDurationInput.required = true;
  } else {
    els.stepDurationInput.required = false;
  }
}

function openStepDialog(index, initialStep) {
  editingStepIndex = index;
  els.stepDialogTitle.textContent = index === null ? 'Add Step' : `Edit Step ${index + 1}`;
  draftStep.op = initialStep?.op || 'S';
  draftStep.r = initialStep?.r ?? 0;
  draftStep.g = initialStep?.g ?? 255;
  draftStep.b = initialStep?.b ?? 255;
  draftStep.ds = initialStep?.ds ?? (draftStep.op === 'S' ? 0 : 30);
  syncDialogUi();
  els.stepDialog.showModal();
}

els.opCards.forEach((btn) => {
  btn.addEventListener('click', () => {
    draftStep.op = btn.dataset.op;
    if (draftStep.op !== 'S' && draftStep.ds < 1) {
      draftStep.ds = draftStep.op === 'C' ? 20 : 30;
    }
    syncDialogUi();
  });
});

function toggleDraftChannel(ch) {
  draftStep[ch] = draftStep[ch] > 0 ? 0 : 255;
  syncDialogUi();
}

els.chRBtn.addEventListener('click', () => toggleDraftChannel('r'));
els.chGBtn.addEventListener('click', () => toggleDraftChannel('g'));
els.chBBtn.addEventListener('click', () => toggleDraftChannel('b'));

els.stepColorPicker.addEventListener('input', () => {
  const { r, g, b } = hexToRgb(els.stepColorPicker.value);
  draftStep.r = r;
  draftStep.g = g;
  draftStep.b = b;
  syncDialogUi();
});

els.stepPresets.forEach((btn) => {
  btn.addEventListener('click', () => {
    const [r, g, b] = btn.dataset.rgb.split(',').map(Number);
    draftStep.r = r;
    draftStep.g = g;
    draftStep.b = b;
    syncDialogUi();
  });
});

els.durChips.forEach((btn) => {
  btn.addEventListener('click', () => {
    const sec = Number(btn.dataset.sec);
    draftStep.ds = Math.round(sec * 10);
    els.stepDurationInput.value = sec.toFixed(1);
  });
});

els.closeDialogBtn.addEventListener('click', () => els.stepDialog.close());

els.stepForm.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const seq = getActiveSequence();
  const meta = OP_META[draftStep.op] || OP_META.S;
  const ds = meta.needsDuration
    ? Math.max(1, Math.min(6000, Math.round(Number(els.stepDurationInput.value || 1) * 10)))
    : 0;

  const saved = {
    id: editingStepIndex !== null ? seq.steps[editingStepIndex].id : nextStepUid(),
    op: draftStep.op,
    r: meta.needsColor ? draftStep.r : 0,
    g: meta.needsColor ? draftStep.g : 0,
    b: meta.needsColor ? draftStep.b : 0,
    ds,
  };

  if (editingStepIndex !== null) {
    seq.steps[editingStepIndex] = saved;
  } else {
    if (seq.steps.length >= MAX_SEQ_STEPS) {
      setStatus(`Maximum ${MAX_SEQ_STEPS} steps per sequence.`, 'error');
      els.stepDialog.close();
      return;
    }
    seq.steps.push(saved);
  }

  els.stepDialog.close();
  renderSequenceSteps();
});

// --- Sequence Library Actions ---
els.addStepBtn.addEventListener('click', () => openStepDialog(null, { op: 'S', r: 0, g: 255, b: 255, ds: 0 }));

els.quickAddBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const op = btn.dataset.op;
    openStepDialog(null, {
      op,
      r: 255,
      g: op === 'C' ? 255 : 145,
      b: op === 'C' ? 255 : 25,
      ds: op === 'S' ? 0 : op === 'C' ? 20 : 30,
    });
  });
});

els.seqSelect.addEventListener('change', () => {
  stopPreview();
  seqStore.activeId = els.seqSelect.value;
  renderSequenceSteps();
});

els.seqNameInput.addEventListener('input', () => {
  const seq = getActiveSequence();
  seq.name = els.seqNameInput.value.trim() || 'Untitled Sequence';
  renderSequenceSelect();
  saveSequenceLibrary();
});

els.seqLoopBtn.addEventListener('click', () => {
  const seq = getActiveSequence();
  seq.loop = !seq.loop;
  renderSequenceSelect();
  saveSequenceLibrary();
});

els.newSeqBtn.addEventListener('click', () => {
  stopPreview();
  const id = `seq_${Date.now()}`;
  seqStore.sequences.push({
    id,
    name: `Yule Pattern ${seqStore.sequences.length + 1}`,
    loop: true,
    steps: [
      { id: nextStepUid(), op: 'S', r: 255, g: 145, b: 25, ds: 0 },
      { id: nextStepUid(), op: 'H', r: 0, g: 0, b: 0, ds: 20 },
      { id: nextStepUid(), op: 'C', r: 18, g: 195, b: 48, ds: 20 },
    ],
  });
  seqStore.activeId = id;
  renderSequenceSteps();
});

els.dupSeqBtn.addEventListener('click', () => {
  stopPreview();
  const cur = getActiveSequence();
  const id = `seq_${Date.now()}`;
  seqStore.sequences.push({
    id,
    name: `${cur.name} (Copy)`,
    loop: cur.loop,
    steps: cur.steps.map((s) => ({ ...s, id: nextStepUid() })),
  });
  seqStore.activeId = id;
  renderSequenceSteps();
});

els.delSeqBtn.addEventListener('click', () => {
  if (seqStore.sequences.length <= 1) return;
  stopPreview();
  seqStore.sequences = seqStore.sequences.filter((s) => s.id !== seqStore.activeId);
  seqStore.activeId = seqStore.sequences[0].id;
  renderSequenceSteps();
});

// --- In-App Live Preview ---
function stopPreview() {
  if (previewRaf) {
    cancelAnimationFrame(previewRaf);
    previewRaf = null;
  }
  els.previewSeqBtn.setAttribute('aria-pressed', 'false');
  els.previewSeqBtn.textContent = 'Preview in App';
}

function evalPreviewAt(seq, elapsedMs) {
  let cur = { r: 0, g: 0, b: 0 };
  const totalMs = seq.steps.reduce((acc, s) => acc + (s.op === 'S' ? 0 : s.ds * 100), 0);
  if (seq.steps.length === 0 || totalMs <= 0) {
    const first = seq.steps[0];
    return first ? { r: first.r, g: first.g, b: first.b } : cur;
  }

  let tMs = seq.loop ? elapsedMs % totalMs : Math.min(elapsedMs, totalMs);
  for (const st of seq.steps) {
    const dur = st.op === 'S' ? 0 : st.ds * 100;
    if (st.op === 'S' || dur === 0) {
      if (st.op !== 'H') cur = { r: st.r, g: st.g, b: st.b };
      continue;
    }
    if (tMs >= dur) {
      tMs -= dur;
      if (st.op !== 'H') cur = { r: st.r, g: st.g, b: st.b };
      continue;
    }
    if (st.op === 'H') return cur;
    if (st.op === 'C') {
      const f = tMs / dur;
      return {
        r: Math.round(cur.r + (st.r - cur.r) * f),
        g: Math.round(cur.g + (st.g - cur.g) * f),
        b: Math.round(cur.b + (st.b - cur.b) * f),
      };
    }
    if (st.op === 'B') {
      const wave = Math.abs(((tMs / 900) % 2) - 1);
      const lvl = 0.15 + 0.85 * wave;
      return {
        r: Math.round(st.r * lvl),
        g: Math.round(st.g * lvl),
        b: Math.round(st.b * lvl),
      };
    }
    if (st.op === 'K') {
      const glint = Math.random() > 0.86 ? 1 : 0.45;
      return {
        r: Math.min(255, Math.round(st.r * glint + (glint === 1 ? 100 : 0))),
        g: Math.min(255, Math.round(st.g * glint + (glint === 1 ? 90 : 0))),
        b: Math.min(255, Math.round(st.b * glint + (glint === 1 ? 75 : 0))),
      };
    }
    if (st.op === 'F') {
      const fl = 0.55 + Math.random() * 0.45;
      return {
        r: Math.round(st.r * fl),
        g: Math.round(st.g * fl),
        b: Math.round(st.b * fl),
      };
    }
  }
  return cur;
}

els.previewSeqBtn.addEventListener('click', () => {
  if (previewRaf) {
    stopPreview();
    renderState();
    return;
  }
  const seq = getActiveSequence();
  if (seq.steps.length === 0) return;

  previewStartMs = performance.now();
  els.previewSeqBtn.setAttribute('aria-pressed', 'true');
  els.previewSeqBtn.textContent = 'Stop Preview';

  const tick = (now) => {
    const c = evalPreviewAt(getActiveSequence(), now - previewStartMs);
    document.documentElement.style.setProperty('--tree-glow', `rgb(${c.r} ${c.g} ${c.b})`);
    previewRaf = requestAnimationFrame(tick);
  };
  previewRaf = requestAnimationFrame(tick);
});

// --- Send / Save / Load Sequence on Arduino ---
function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendSequenceToTree() {
  const seq = getActiveSequence();
  if (seq.steps.length === 0) {
    setStatus('Add at least one step before sending.', 'error');
    return;
  }

  els.sendSeqBtn.disabled = true;
  els.syncAllSeqBtn.disabled = true;
  try {
    setStatus('Sending sequence to Arduino slot 1...', 'idle');
    await transmitRaw('SEQCLR:0');
    await sleepMs(45);

    for (let i = 0; i < seq.steps.length; i += 1) {
      const st = seq.steps[i];
      setStatus(`Uploading step ${i + 1} of ${seq.steps.length}...`, 'idle');
      await transmitRaw(`SEQADD:${st.op},${st.r},${st.g},${st.b},${st.ds}`);
      await sleepMs(45);
    }

    await transmitRaw(`SEQPLAY:0,${seq.loop ? 1 : 0}`);
    state.mode = 'CUSTOM';
    state.power = 1;
    renderState();
    setStatus(`Playing "${seq.name}" (${seq.steps.length} steps) on tree!`, 'online');
  } catch (err) {
    setStatus(err.message || 'Could not send sequence to tree.', 'error');
  } finally {
    els.sendSeqBtn.disabled = false;
    els.syncAllSeqBtn.disabled = false;
  }
}

async function syncAllSequencesToTree() {
  const nonEmpty = seqStore.sequences.filter((s) => s.steps.length > 0).slice(0, MAX_CUSTOM_SLOTS);
  if (nonEmpty.length === 0) {
    setStatus('Add steps to at least one sequence first.', 'error');
    return;
  }

  els.sendSeqBtn.disabled = true;
  els.syncAllSeqBtn.disabled = true;
  try {
    setStatus('Clearing tree sequence slots...', 'idle');
    await transmitRaw('SEQCLR:ALL');
    await sleepMs(45);

    let totalSent = 0;
    let slotsSent = 0;
    for (let s = 0; s < nonEmpty.length; s += 1) {
      const seq = nonEmpty[s];
      if (totalSent + seq.steps.length > MAX_SEQ_STEPS) break;
      await transmitRaw(`SEQSLOT:${s}`);
      await sleepMs(40);
      await transmitRaw(`SEQLOOP:${s},${seq.loop ? 1 : 0}`);
      await sleepMs(40);
      for (let i = 0; i < seq.steps.length; i += 1) {
        const st = seq.steps[i];
        totalSent += 1;
        setStatus(`Syncing "${seq.name}" (${totalSent} steps)...`, 'idle');
        await transmitRaw(`SEQADD:${st.op},${st.r},${st.g},${st.b},${st.ds}`);
        await sleepMs(45);
      }
      slotsSent += 1;
    }

    await transmitRaw('M:SHUFFLE');
    state.mode = 'SHUFFLE';
    state.power = 1;
    renderState();
    setStatus(
      `Synced ${slotsSent} custom sequence(s) (${totalSent} steps) & started Shuffle All!`,
      'online'
    );
  } catch (err) {
    setStatus(err.message || 'Could not sync sequences to tree.', 'error');
  } finally {
    els.sendSeqBtn.disabled = false;
    els.syncAllSeqBtn.disabled = false;
  }
}

function importArduinoSequence(buf) {
  const existing = seqStore.sequences.find((s) => s.id === 'arduino-tree');
  const next = {
    id: 'arduino-tree',
    name: 'Arduino Tree Sequence',
    loop: buf.loop,
    steps: buf.steps,
  };
  if (existing) {
    Object.assign(existing, next);
  } else {
    seqStore.sequences.unshift(next);
  }
  seqStore.activeId = 'arduino-tree';
  renderSequenceSteps();
  setStatus(`Loaded ${buf.steps.length} steps from Arduino.`, 'online');
}

els.sendSeqBtn.addEventListener('click', sendSequenceToTree);
els.syncAllSeqBtn.addEventListener('click', syncAllSequencesToTree);
els.saveSeqTreeBtn.addEventListener('click', () => {
  queueCommand('save', 'SAVE', true);
  setStatus('Saved settings & custom sequence to Arduino memory.', 'online');
});
els.loadSeqTreeBtn.addEventListener('click', () => {
  transmitRaw('SEQ?')
    .then(() => setStatus('Requested sequence from Arduino...', 'idle'))
    .catch((err) => setStatus(err.message, 'error'));
});

// --- View Routing ---
function switchView(viewName, moveFocus = false) {
  const isSeq = viewName === 'sequences';
  if (!isSeq) {
    els.navControls.setAttribute('aria-current', 'page');
    els.navSequences.removeAttribute('aria-current');
  } else {
    els.navSequences.setAttribute('aria-current', 'page');
    els.navControls.removeAttribute('aria-current');
  }

  els.viewControls.classList.toggle('inactive', isSeq);
  els.viewControls.setAttribute('aria-hidden', String(isSeq));
  if (isSeq) els.viewControls.setAttribute('inert', '');
  else els.viewControls.removeAttribute('inert');

  els.viewSequences.classList.toggle('inactive', !isSeq);
  els.viewSequences.setAttribute('aria-hidden', String(!isSeq));
  if (!isSeq) els.viewSequences.setAttribute('inert', '');
  else els.viewSequences.removeAttribute('inert');

  if (moveFocus) {
    (isSeq ? els.viewSequences : els.viewControls).focus();
  }
}

window.addEventListener('hashchange', () => {
  switchView(location.hash === '#sequences' ? 'sequences' : 'controls', true);
});

// Initialize UI
renderState();
renderSequenceSteps();
switchView(location.hash === '#sequences' ? 'sequences' : 'controls', false);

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
