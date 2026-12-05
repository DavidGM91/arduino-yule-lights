/*
 * Arduino Uno Yule Tree RGB Controller
 * ------------------------------------
 * Hardware:
 *   - 4-pin Common-Anode 5V RGB LED strip (5V, R, G, B)
 *   - Wireless Bluetooth module (HC-05 / BC417 with State, RXD, TXD, GND, VCC, KEY)
 *
 * Pin Mapping (Arduino Uno):
 *   RGB Strip (via 220-330 ohm resistors in direct mode, OR via N-MOSFET/NPN drivers):
 *     - Pin 9  (PWM) -> R channel
 *     - Pin 10 (PWM) -> G channel
 *     - Pin 11 (PWM) -> B channel
 *     - Pin 12       -> Strip 5V pin (enabled by USE_GPIO_5V_PIN; leaves Arduino 5V free for BT)
 *
 *   Bluetooth Module (HC-05 / BC417):
 *     - Pin 2 (RX)   <- Module TXD  (direct; 3.3V HIGH is valid on Uno)
 *     - Pin 4 (TX)   -> Voltage Divider (1k + 2k ohm) -> Module RXD (3.3V safe!)
 *     - 5V           -> Module VCC  (module onboard regulator expects 3.6-6V)
 *     - GND          -> Module GND
 *     - Pin 7        <- Module STATE (optional; set READ_BT_STATE_PIN to 1 if wired)
 *     - KEY          -> Leave unconnected (or tie to GND) for normal data mode
 *
 * Serial / Bluetooth Protocol (9600 baud, newline '\n' terminated):
 *   P:1          -> Power ON
 *   P:0          -> Power OFF
 *   C:r,g,b      -> Solid color (0-255 each)
 *   T:r,g,b      -> Tint color without leaving current effect (0-255 each)
 *   M:<MODE>     -> Effect: SOLID, YULE, FIRE, RAINBOW, TWINKLE, BREATHE, AURORA, CANDY, CUSTOM, SHUFFLE
 *   B:<0-255>    -> Master brightness
 *   S:<1-100>    -> Animation speed
 *   I:<0|1>      -> Output polarity (1 = active-LOW direct common-anode, 0 = active-HIGH MOSFET)
 *   SEQCLR       -> Clear all custom sequence slots (or SEQCLR:<slot> for 0-5)
 *   SEQSLOT:<n>  -> Select target custom slot (0-5) for SEQADD / SEQLOOP
 *   SEQLOOP:<n>,<0|1> -> Set loop flag for slot n
 *   SEQADD:<op>,<r>,<g>,<b>,<ds> -> Add step to target slot (op: S/H/C/B/K/F, ds in 0.1s)
 *   SEQPLAY:<0|1> -> Play target slot (or SEQPLAY:<slot>,<0|1>)
 *   SEQ?         -> Dump current active custom slot steps
 *   SAVE         -> Save current settings & sequence to EEPROM
 *   BTRATE:<n>   -> Set Bluetooth baud (9600, 19200, 38400, 57600, 115200)
 *   BTCHECK      -> Check Pin 2 idle voltage & probe AT response across bauds
 *   ? or STATUS  -> Query current state
 */

#include <SoftwareSerial.h>
#include <EEPROM.h>
#include <avr/pgmspace.h>
#include <ctype.h>
#include <stdlib.h>
#include <string.h>

// Set to 1 when RGB pins are connected directly (through 220-330 ohm resistors)
// to a Common-Anode (+5V) strip: PWM is inverted (255 = off, 0 = full sink).
// Set to 0 if you upgrade to 3x N-channel MOSFETs or NPN low-side transistors.
#define DEFAULT_INVERT_PWM 1

// Optional: set to 1 if you wire the HC-05 STATE pin to Arduino pin 7.
#define READ_BT_STATE_PIN 0

// Set to 1 to drive the RGB strip's 5V pin from Digital Pin 12 (HIGH),
// freeing the Arduino's dedicated 5V pin for the HC-05 BT module.
// Automatically caps total combined RGB duty cycle so Pin 12 stays <= ~20 mA
// when using 220-330 ohm series resistors on R, G, B.
// Set to 0 if powering the strip from the real 5V rail or an external supply.
#define USE_GPIO_5V_PIN 1

const uint8_t PIN_RED = 10;
const uint8_t PIN_GREEN = 11;
const uint8_t PIN_BLUE = 9;
const uint8_t PIN_STRIP_5V = 12;

const uint8_t PIN_BT_RX = 2;     // Arduino RX <- HC-05 TXD
const uint8_t PIN_BT_TX = 4;     // Arduino TX -> voltage divider -> HC-05 RXD
const uint8_t PIN_BT_STATE = 7;  // Optional HC-05 STATE pin

const uint32_t SERIAL_BAUD = 9600;
const uint16_t EEPROM_MAGIC = 0x5956; // "YV"
const int EEPROM_ADDR = 0;
const int EEPROM_SEQ_ADDR = 32;
const uint16_t SEQ_MAGIC = 0x5352; // "SR"
const uint8_t MAX_CUSTOM_SLOTS = 6;
const uint8_t MAX_POOL_STEPS = 60;

SoftwareSerial btSerial(PIN_BT_RX, PIN_BT_TX);

enum LightMode : uint8_t {
  MODE_SOLID = 0,
  MODE_YULE,
  MODE_FIRE,
  MODE_RAINBOW,
  MODE_TWINKLE,
  MODE_BREATHE,
  MODE_AURORA,
  MODE_CANDY,
  MODE_CUSTOM,
  MODE_SHUFFLE,
  MODE_COUNT
};

enum SeqOp : uint8_t {
  OP_SET = 0,   // S: Instant color jump
  OP_HOLD,      // H: Hold current color for durationDs (tenths of sec)
  OP_CHANGE_TO, // C: Smooth fade to (r, g, b) over durationDs
  OP_BREATHE,   // B: Pulse in (r, g, b) over durationDs
  OP_SPARKLE,   // K: Twinkle glints over (r, g, b) for durationDs
  OP_FLICKER,   // F: Candle flicker tinted by (r, g, b) for durationDs
  OP_COUNT
};

struct SeqStep {
  uint8_t op;
  uint8_t r;
  uint8_t g;
  uint8_t b;
  uint16_t durationDs;
};

struct MultiSeqStore {
  uint16_t magic;
  uint8_t activeSlot;
  uint8_t totalSteps;
  uint8_t slotOffset[MAX_CUSTOM_SLOTS];
  uint8_t slotLen[MAX_CUSTOM_SLOTS];
  uint8_t slotLoop[MAX_CUSTOM_SLOTS];
  SeqStep steps[MAX_POOL_STEPS];
};

struct Settings {
  uint16_t magic;
  uint8_t power;
  uint8_t mode;
  uint8_t r;
  uint8_t g;
  uint8_t b;
  uint8_t brightness;
  uint8_t speed;
  uint8_t invertPwm;
  uint32_t btBaud;
};

Settings cfg = {
  EEPROM_MAGIC,
  1,          // power ON at startup
  MODE_YULE,  // festive Yule cycle by default
  255, 145, 25, // warm Yule gold tint
  210,        // brightness
  45,         // speed (1..100)
  DEFAULT_INVERT_PWM,
  38400UL     // matched BC417/HC-05 module baud rate
};

// CIE / Gamma 2.2 lookup table for richer LED fades
const uint8_t PROGMEM GAMMA8[256] = {
    0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,
    0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  1,  1,  1,  1,
    1,  1,  1,  1,  1,  1,  1,  1,  1,  2,  2,  2,  2,  2,  2,  2,
    2,  3,  3,  3,  3,  3,  3,  3,  4,  4,  4,  4,  4,  5,  5,  5,
    5,  6,  6,  6,  6,  7,  7,  7,  7,  8,  8,  8,  9,  9,  9, 10,
   10, 10, 11, 11, 11, 12, 12, 13, 13, 13, 14, 14, 15, 15, 16, 16,
   17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22, 22, 23, 24, 24, 25,
   25, 26, 27, 27, 28, 29, 29, 30, 31, 32, 32, 33, 34, 35, 35, 36,
   37, 38, 39, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 50,
   51, 52, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 66, 67, 68,
   69, 70, 72, 73, 74, 75, 77, 78, 79, 81, 82, 83, 85, 86, 87, 89,
   90, 92, 93, 95, 96, 98, 99,101,102,104,105,107,109,110,112,114,
  115,117,119,120,122,124,126,127,129,131,133,135,137,138,140,142,
  144,146,148,150,152,154,156,158,160,162,164,167,169,171,173,175,
  177,180,182,184,186,189,191,193,196,198,200,203,205,208,210,213,
  215,218,220,223,225,228,231,233,236,239,241,244,247,249,252,255
};

struct RGB {
  uint8_t r;
  uint8_t g;
  uint8_t b;
};

const char* const MODE_NAMES[MODE_COUNT] = {
  "SOLID",
  "YULE",
  "FIRE",
  "RAINBOW",
  "TWINKLE",
  "BREATHE",
  "AURORA",
  "CANDY",
  "CUSTOM",
  "SHUFFLE"
};

MultiSeqStore seq;
uint8_t uploadSlot = 0;
uint8_t seqIdx = 0;
uint32_t seqStepStartMs = 0;
RGB seqCurrent = { 0, 255, 255 };
RGB seqFrom = { 0, 255, 255 };
bool seqDone = false;
bool seqCompletedLoop = false;
uint32_t seqFxMs = 0;
uint8_t seqSpark = 0;
uint8_t seqFlicker = 180;

// Shuffle All state
uint8_t shuffleSubMode = MODE_YULE;
uint8_t shuffleLastChoice = 255;
uint32_t shuffleStartMs = 0;
uint32_t shuffleDurationMs = 15000UL;
RGB shuffleTint = { 255, 145, 25 };
RGB shuffleLastFrame = { 255, 145, 25 };
RGB shuffleBlendFrom = { 255, 145, 25 };
bool shuffleBlending = false;

// Fixed-size serial line buffers (avoids heap fragmentation)
const uint8_t CMD_BUF_SIZE = 48;
char usbBuf[CMD_BUF_SIZE];
uint8_t usbLen = 0;
char btBuf[CMD_BUF_SIZE];
uint8_t btLen = 0;

// Animation state
uint32_t lastFrameMs = 0;
uint32_t phaseAccum = 0;
uint32_t lastStepMs = 0;
uint8_t fireLevel = 180;
uint8_t twinkleSpark = 0;
uint8_t rngState = 73;

uint8_t fastRandom() {
  rngState ^= (uint8_t)(rngState << 3);
  rngState ^= (uint8_t)(rngState >> 5);
  rngState += 41;
  return rngState;
}

uint8_t applyGamma(uint8_t val) {
  return pgm_read_byte(&GAMMA8[val]);
}

uint8_t scale8(uint8_t a, uint8_t b) {
  return (uint8_t)(((uint16_t)a * (uint16_t)b + 127U) / 255U);
}

RGB lerpRGB(RGB c1, RGB c2, uint8_t t) {
  uint8_t inv = 255 - t;
  RGB out;
  out.r = (uint8_t)(((uint16_t)c1.r * inv + (uint16_t)c2.r * t) / 255U);
  out.g = (uint8_t)(((uint16_t)c1.g * inv + (uint16_t)c2.g * t) / 255U);
  out.b = (uint8_t)(((uint16_t)c1.b * inv + (uint16_t)c2.b * t) / 255U);
  return out;
}

RGB samplePalette(const RGB* palette, uint8_t count, uint16_t pos16) {
  uint32_t scaled = (uint32_t)pos16 * count;
  uint8_t idx = (uint8_t)(scaled >> 16);
  uint8_t nextIdx = (uint8_t)((idx + 1) % count);
  uint8_t frac = (uint8_t)((scaled >> 8) & 0xFF);
  return lerpRGB(palette[idx], palette[nextIdx], frac);
}

RGB wheelRGB(uint8_t pos) {
  pos = 255 - pos;
  if (pos < 85) {
    return { (uint8_t)(255 - pos * 3), 0, (uint8_t)(pos * 3) };
  }
  if (pos < 170) {
    pos -= 85;
    return { 0, (uint8_t)(pos * 3), (uint8_t)(255 - pos * 3) };
  }
  pos -= 170;
  return { (uint8_t)(pos * 3), (uint8_t)(255 - pos * 3), 0 };
}

// Smooth triangle wave 0..255..0 across 0..255 input
uint8_t triWave8(uint8_t x) {
  return (x < 128) ? (uint8_t)(x * 2) : (uint8_t)((255 - x) * 2);
}

void writePwmDuty(uint8_t pin, uint8_t duty) {
  uint8_t pwm = cfg.invertPwm ? (uint8_t)(255 - duty) : duty;
  analogWrite(pin, pwm);
}

void outputRGB(RGB c) {
  if (!cfg.power) {
    writePwmDuty(PIN_RED, 0);
    writePwmDuty(PIN_GREEN, 0);
    writePwmDuty(PIN_BLUE, 0);
    return;
  }
  uint8_t rDuty = applyGamma(scale8(c.r, cfg.brightness));
  uint8_t gDuty = applyGamma(scale8(c.g, cfg.brightness));
  uint8_t bDuty = applyGamma(scale8(c.b, cfg.brightness));

#if USE_GPIO_5V_PIN
  // Keep total sink/source current across Pin 12 safely below ~20 mA (with >=220 ohm resistors)
  if (cfg.invertPwm) {
    uint16_t dutySum = (uint16_t)rDuty + (uint16_t)gDuty + (uint16_t)bDuty;
    const uint16_t MAX_DUTY_SUM = 430U;
    if (dutySum > MAX_DUTY_SUM) {
      rDuty = (uint8_t)(((uint32_t)rDuty * MAX_DUTY_SUM) / dutySum);
      gDuty = (uint8_t)(((uint32_t)gDuty * MAX_DUTY_SUM) / dutySum);
      bDuty = (uint8_t)(((uint32_t)bDuty * MAX_DUTY_SUM) / dutySum);
    }
  }
#endif

  writePwmDuty(PIN_RED, rDuty);
  writePwmDuty(PIN_GREEN, gDuty);
  writePwmDuty(PIN_BLUE, bDuty);
}

void resetSeqPlayback(uint32_t now) {
  seqIdx = 0;
  seqStepStartMs = now;
  uint8_t len = seq.slotLen[seq.activeSlot];
  seqDone = (len == 0);
  seqCompletedLoop = false;
  if (len > 0) {
    const SeqStep& first = seq.steps[seq.slotOffset[seq.activeSlot]];
    if (first.op == OP_SET) {
      seqCurrent = { first.r, first.g, first.b };
    }
  }
  seqFrom = seqCurrent;
}

void seqClearAll() {
  seq.magic = SEQ_MAGIC;
  seq.activeSlot = 0;
  seq.totalSteps = 0;
  uploadSlot = 0;
  for (uint8_t i = 0; i < MAX_CUSTOM_SLOTS; i++) {
    seq.slotOffset[i] = 0;
    seq.slotLen[i] = 0;
    seq.slotLoop[i] = 1;
  }
}

void seqClearSlot(uint8_t s) {
  if (s >= MAX_CUSTOM_SLOTS) return;
  uint8_t off = seq.slotOffset[s];
  uint8_t len = seq.slotLen[s];
  if (len > 0) {
    uint8_t tailStart = off + len;
    uint8_t tailCount = seq.totalSteps - tailStart;
    if (tailCount > 0) {
      memmove(&seq.steps[off], &seq.steps[tailStart], tailCount * sizeof(SeqStep));
    }
    seq.totalSteps -= len;
    seq.slotLen[s] = 0;
    for (uint8_t k = 0; k < MAX_CUSTOM_SLOTS; k++) {
      if (k != s && seq.slotLen[k] > 0 && seq.slotOffset[k] >= tailStart) {
        seq.slotOffset[k] -= len;
      }
    }
  }
  seq.slotOffset[s] = seq.totalSteps;
}

bool seqAppendStep(uint8_t s, const SeqStep& st) {
  if (s >= MAX_CUSTOM_SLOTS || seq.totalSteps >= MAX_POOL_STEPS) return false;
  if (seq.slotLen[s] == 0) {
    seq.slotOffset[s] = seq.totalSteps;
    seq.steps[seq.totalSteps++] = st;
    seq.slotLen[s] = 1;
    return true;
  }
  uint8_t insertPos = seq.slotOffset[s] + seq.slotLen[s];
  uint8_t tailCount = seq.totalSteps - insertPos;
  if (tailCount > 0) {
    memmove(&seq.steps[insertPos + 1], &seq.steps[insertPos], tailCount * sizeof(SeqStep));
    for (uint8_t k = 0; k < MAX_CUSTOM_SLOTS; k++) {
      if (k != s && seq.slotLen[k] > 0 && seq.slotOffset[k] >= insertPos) {
        seq.slotOffset[k]++;
      }
    }
  }
  seq.steps[insertPos] = st;
  seq.slotLen[s]++;
  seq.totalSteps++;
  return true;
}

void loadDefaultSequence() {
  seqClearAll();
  seqAppendStep(0, { OP_SET,       0, 255, 255,  0 }); // Set(GB)
  seqAppendStep(0, { OP_HOLD,      0,   0,   0, 30 }); // Hold(3s)
  seqAppendStep(0, { OP_CHANGE_TO, 255, 255, 255, 20 }); // ChangeTo(RGB, 2s)
  seqAppendStep(0, { OP_HOLD,      0,   0,   0, 30 }); // Hold(3s)
  seqAppendStep(0, { OP_CHANGE_TO, 255, 145, 25, 20 }); // ChangeTo(Gold, 2s)
  resetSeqPlayback(millis());
}

void pickNextShuffle(uint32_t now) {
  // Candidates: 7 default animated modes (0..6) + up to 6 custom slots (7..12)
  const uint8_t DEFAULT_MODES[7] = {
    MODE_YULE, MODE_FIRE, MODE_RAINBOW, MODE_TWINKLE, MODE_BREATHE, MODE_AURORA, MODE_CANDY
  };
  uint8_t candidates[7 + MAX_CUSTOM_SLOTS];
  uint8_t count = 0;
  for (uint8_t i = 0; i < 7; i++) {
    candidates[count++] = i;
  }
  for (uint8_t s = 0; s < MAX_CUSTOM_SLOTS; s++) {
    if (seq.slotLen[s] > 0) {
      candidates[count++] = (uint8_t)(7 + s);
    }
  }

  uint8_t choice = candidates[0];
  if (count > 1) {
    rngState ^= (uint8_t)(now & 0xFFU);
    uint8_t idx = (uint8_t)(fastRandom() % count);
    if (candidates[idx] == shuffleLastChoice) {
      idx = (uint8_t)((idx + 1) % count);
    }
    choice = candidates[idx];
  }
  shuffleLastChoice = choice;
  shuffleStartMs = now;
  shuffleBlendFrom = shuffleLastFrame;
  shuffleBlending = true;

  if (choice < 7) {
    shuffleSubMode = DEFAULT_MODES[choice];
    shuffleDurationMs = 12000UL + (uint32_t)(fastRandom() % 9) * 1000UL; // 12s..20s
    static const RGB tints[6] = {
      { 255, 145,  25 }, // Yule Gold
      { 230,  20,  24 }, // Holly Red
      {  18, 195,  48 }, // Pine Green
      {  30, 145, 255 }, // Winter Ice
      { 165,  45, 245 }, // Plum Frost
      { 255, 205, 125 }  // Warm Candle
    };
    shuffleTint = tints[fastRandom() % 6];
  } else {
    uint8_t slot = (uint8_t)(choice - 7);
    shuffleSubMode = MODE_CUSTOM;
    seq.activeSlot = slot;
    resetSeqPlayback(now);
    shuffleDurationMs = 24000UL; // cap very long custom sequences
  }
}

void loadSettings() {
  Settings stored;
  EEPROM.get(EEPROM_ADDR, stored);
  if (stored.magic == EEPROM_MAGIC && stored.mode < MODE_COUNT) {
    cfg = stored;
    if (cfg.speed < 1) cfg.speed = 1;
    if (cfg.speed > 100) cfg.speed = 100;
    cfg.power = cfg.power ? 1 : 0;
    cfg.invertPwm = cfg.invertPwm ? 1 : 0;
    if (cfg.btBaud != 9600UL && cfg.btBaud != 19200UL && cfg.btBaud != 38400UL
        && cfg.btBaud != 57600UL && cfg.btBaud != 115200UL) {
      cfg.btBaud = 38400UL;
    }
  }

  MultiSeqStore storedSeq;
  EEPROM.get(EEPROM_SEQ_ADDR, storedSeq);
  bool seqOk = (storedSeq.magic == SEQ_MAGIC
                && storedSeq.activeSlot < MAX_CUSTOM_SLOTS
                && storedSeq.totalSteps <= MAX_POOL_STEPS);
  if (seqOk) {
    for (uint8_t i = 0; i < MAX_CUSTOM_SLOTS; i++) {
      if ((uint16_t)storedSeq.slotOffset[i] + (uint16_t)storedSeq.slotLen[i] > storedSeq.totalSteps) {
        seqOk = false;
        break;
      }
      storedSeq.slotLoop[i] = storedSeq.slotLoop[i] ? 1 : 0;
    }
  }
  if (seqOk) {
    seq = storedSeq;
    resetSeqPlayback(millis());
  } else {
    loadDefaultSequence();
  }
}

void saveSettings() {
  cfg.magic = EEPROM_MAGIC;
  EEPROM.put(EEPROM_ADDR, cfg);
  seq.magic = SEQ_MAGIC;
  EEPROM.put(EEPROM_SEQ_ADDR, seq);
}

char seqOpChar(uint8_t op) {
  switch (op) {
    case OP_SET: return 'S';
    case OP_HOLD: return 'H';
    case OP_CHANGE_TO: return 'C';
    case OP_BREATHE: return 'B';
    case OP_SPARKLE: return 'K';
    case OP_FLICKER: return 'F';
    default: return 'S';
  }
}

bool parseSeqOpChar(char ch, uint8_t& opOut) {
  switch ((char)toupper((unsigned char)ch)) {
    case 'S': opOut = OP_SET; return true;
    case 'H': opOut = OP_HOLD; return true;
    case 'C': opOut = OP_CHANGE_TO; return true;
    case 'B': opOut = OP_BREATHE; return true;
    case 'K': opOut = OP_SPARKLE; return true;
    case 'F': opOut = OP_FLICKER; return true;
    default: return false;
  }
}

void printSequence(Stream& out) {
  uint8_t s = seq.activeSlot;
  uint8_t off = seq.slotOffset[s];
  uint8_t len = seq.slotLen[s];
  out.print(F("SEQ:SLOT="));
  out.print(s);
  out.print(F(",LOOP="));
  out.print(seq.slotLoop[s]);
  out.print(F(",N="));
  out.println(len);
  for (uint8_t i = 0; i < len; i++) {
    const SeqStep& st = seq.steps[off + i];
    out.print(F("SEQSTEP:"));
    out.print(i);
    out.print(',');
    out.print(seqOpChar(st.op));
    out.print(',');
    out.print(st.r);
    out.print(',');
    out.print(st.g);
    out.print(',');
    out.print(st.b);
    out.print(',');
    out.println(st.durationDs);
  }
  out.println(F("SEQEND"));
}

void printStatus(Stream& out) {
  uint8_t btConnected = 0;
#if READ_BT_STATE_PIN
  btConnected = digitalRead(PIN_BT_STATE) == HIGH ? 1 : 0;
#endif
  out.print(F("OK:P="));
  out.print(cfg.power);
  out.print(F(",M="));
  out.print(MODE_NAMES[cfg.mode]);
  out.print(F(",C="));
  out.print(cfg.r);
  out.print(',');
  out.print(cfg.g);
  out.print(',');
  out.print(cfg.b);
  out.print(F(",B="));
  out.print(cfg.brightness);
  out.print(F(",S="));
  out.print(cfg.speed);
  out.print(F(",I="));
  out.print(cfg.invertPwm);
  out.print(F(",BT="));
  out.print(btConnected);
  out.print(F(",BAUD="));
  out.println(cfg.btBaud);
}

void runBtDiagnostics() {
  btSerial.end();
  pinMode(PIN_BT_RX, INPUT); // No internal pullup so we measure real external drive
  delayMicroseconds(50);
  uint8_t highSamples = 0;
  for (uint8_t i = 0; i < 20; i++) {
    if (digitalRead(PIN_BT_RX) == HIGH) highSamples++;
    delay(1);
  }
  Serial.print(F("DIAG:PIN2_EXT_HIGH="));
  Serial.print(highSamples);
  Serial.print(F("/20,BTBAUD="));
  Serial.println(cfg.btBaud);

  static const uint32_t probeRates[] = { 9600UL, 38400UL, 115200UL, 57600UL, 19200UL };
  for (uint8_t i = 0; i < 5; i++) {
    btSerial.begin(probeRates[i]);
    while (btSerial.available()) btSerial.read();
    btSerial.print(F("AT\r\n"));
    delay(200);
    Serial.print(F("DIAG:AT_"));
    Serial.print(probeRates[i]);
    Serial.print(F("="));
    if (btSerial.available()) {
      while (btSerial.available()) {
        char c = (char)btSerial.read();
        if (c >= 32 && c <= 126) Serial.write(c);
        else {
          Serial.print(F("\\x"));
          if ((uint8_t)c < 16) Serial.print('0');
          Serial.print((uint8_t)c, HEX);
        }
      }
      Serial.println();
    } else {
      Serial.println(F("(none)"));
    }
    btSerial.end();
  }
  btSerial.begin(cfg.btBaud);
}

void sendStatusToBoth() {
  printStatus(Serial);
  printStatus(btSerial);
}

void sendErr(Stream& out, const __FlashStringHelper* msg) {
  out.print(F("ERR:"));
  out.println(msg);
}

bool parseModeName(const char* name, uint8_t& outMode) {
  for (uint8_t i = 0; i < MODE_COUNT; i++) {
    const char* a = name;
    const char* b = MODE_NAMES[i];
    bool match = true;
    while (*a || *b) {
      if (toupper((unsigned char)*a) != *b) {
        match = false;
        break;
      }
      a++;
      b++;
    }
    if (match) {
      outMode = i;
      return true;
    }
  }
  return false;
}

bool parseRGB(const char* s, uint8_t& r, uint8_t& g, uint8_t& b) {
  char* endPtr = nullptr;
  long rv = strtol(s, &endPtr, 10);
  if (endPtr == s || *endPtr != ',') return false;
  long gv = strtol(endPtr + 1, &endPtr, 10);
  if (*endPtr != ',') return false;
  long bv = strtol(endPtr + 1, &endPtr, 10);
  if (*endPtr != '\0') return false;
  if (rv < 0 || rv > 255 || gv < 0 || gv > 255 || bv < 0 || bv > 255) return false;
  r = (uint8_t)rv;
  g = (uint8_t)gv;
  b = (uint8_t)bv;
  return true;
}

bool parseSeqAdd(const char* s, SeqStep& out) {
  if (!s || !s[0] || s[1] != ',') return false;
  uint8_t op = 0;
  if (!parseSeqOpChar(s[0], op)) return false;

  char* endPtr = nullptr;
  long rv = strtol(s + 2, &endPtr, 10);
  if (endPtr == s + 2 || *endPtr != ',') return false;
  long gv = strtol(endPtr + 1, &endPtr, 10);
  if (*endPtr != ',') return false;
  long bv = strtol(endPtr + 1, &endPtr, 10);
  if (*endPtr != ',') return false;
  long ds = strtol(endPtr + 1, &endPtr, 10);
  if (*endPtr != '\0') return false;

  if (rv < 0 || rv > 255 || gv < 0 || gv > 255 || bv < 0 || bv > 255) return false;
  if (ds < 0 || ds > 65535) return false;

  out.op = op;
  out.r = (uint8_t)rv;
  out.g = (uint8_t)gv;
  out.b = (uint8_t)bv;
  out.durationDs = (uint16_t)ds;
  return true;
}

void trimInPlace(char* s) {
  size_t len = strlen(s);
  while (len > 0 && isspace((unsigned char)s[len - 1])) {
    s[--len] = '\0';
  }
  size_t start = 0;
  while (s[start] && isspace((unsigned char)s[start])) {
    start++;
  }
  if (start > 0) {
    memmove(s, s + start, len - start + 1);
  }
}

void handleCommand(char* raw, Stream& source) {
  trimInPlace(raw);
  if (raw[0] == '\0') return;

  if (strcmp(raw, "?") == 0 || strcasecmp(raw, "STATUS") == 0) {
    printStatus(source);
    return;
  }

  if (strcasecmp(raw, "SAVE") == 0) {
    saveSettings();
    sendStatusToBoth();
    return;
  }

  if (strcasecmp(raw, "SEQCLR") == 0) {
    seqClearAll();
    resetSeqPlayback(millis());
    source.println(F("OK:SEQCLR"));
    return;
  }

  if (strncasecmp(raw, "SEQCLR:", 7) == 0) {
    if (strcasecmp(raw + 7, "ALL") == 0) {
      seqClearAll();
    } else {
      long slot = atol(raw + 7);
      if (slot < 0 || slot >= MAX_CUSTOM_SLOTS) {
        sendErr(source, F("BAD_SLOT"));
        return;
      }
      uploadSlot = (uint8_t)slot;
      seqClearSlot(uploadSlot);
    }
    resetSeqPlayback(millis());
    source.println(F("OK:SEQCLR"));
    return;
  }

  if (strncasecmp(raw, "SEQSLOT:", 8) == 0) {
    long slot = atol(raw + 8);
    if (slot < 0 || slot >= MAX_CUSTOM_SLOTS) {
      sendErr(source, F("BAD_SLOT"));
      return;
    }
    uploadSlot = (uint8_t)slot;
    source.print(F("OK:SEQSLOT="));
    source.println(uploadSlot);
    return;
  }

  if (strncasecmp(raw, "SEQLOOP:", 8) == 0) {
    char* comma = strchr(raw + 8, ',');
    if (!comma) {
      sendErr(source, F("BAD_FORMAT"));
      return;
    }
    *comma = '\0';
    long slot = atol(raw + 8);
    if (slot < 0 || slot >= MAX_CUSTOM_SLOTS) {
      sendErr(source, F("BAD_SLOT"));
      return;
    }
    seq.slotLoop[slot] = (comma[1] == '0') ? 0 : 1;
    source.print(F("OK:SEQLOOP="));
    source.println(seq.slotLoop[slot]);
    return;
  }

  if (strcasecmp(raw, "SEQ?") == 0) {
    printSequence(source);
    return;
  }

  if (strncasecmp(raw, "SEQADD:", 7) == 0) {
    SeqStep step;
    if (!parseSeqAdd(raw + 7, step)) {
      sendErr(source, F("BAD_SEQ_STEP"));
      return;
    }
    if (!seqAppendStep(uploadSlot, step)) {
      sendErr(source, F("SEQ_FULL"));
      return;
    }
    source.print(F("OK:SEQADD="));
    source.println(seq.slotLen[uploadSlot]);
    return;
  }

  if (strncasecmp(raw, "SEQPLAY:", 8) == 0) {
    const char* arg = raw + 8;
    char* comma = strchr(arg, ',');
    if (comma) {
      *comma = '\0';
      long slot = atol(arg);
      if (slot >= 0 && slot < MAX_CUSTOM_SLOTS) {
        seq.activeSlot = (uint8_t)slot;
      }
      seq.slotLoop[seq.activeSlot] = (comma[1] == '0') ? 0 : 1;
    } else {
      seq.activeSlot = uploadSlot;
      seq.slotLoop[seq.activeSlot] = (arg[0] == '0') ? 0 : 1;
    }
    resetSeqPlayback(millis());
    cfg.mode = MODE_CUSTOM;
    cfg.power = 1;
    sendStatusToBoth();
    return;
  }

  if (strcasecmp(raw, "BTCHECK") == 0) {
    runBtDiagnostics();
    return;
  }

  if (strncasecmp(raw, "BTRATE:", 7) == 0) {
    uint32_t rate = (uint32_t)atol(raw + 7);
    if (rate == 9600UL || rate == 19200UL || rate == 38400UL
        || rate == 57600UL || rate == 115200UL) {
      cfg.btBaud = rate;
      btLen = 0;
      btSerial.end();
      btSerial.begin(cfg.btBaud);
      saveSettings();
      sendStatusToBoth();
    } else {
      sendErr(source, F("BAD_BAUD"));
    }
    return;
  }

  // Expect KEY:VALUE
  char* colon = strchr(raw, ':');
  if (!colon) {
    sendErr(source, F("BAD_FORMAT"));
    return;
  }

  *colon = '\0';
  char* key = raw;
  char* val = colon + 1;
  trimInPlace(key);
  trimInPlace(val);

  if (strlen(key) != 1) {
    sendErr(source, F("UNKNOWN_CMD"));
    return;
  }

  char cmd = (char)toupper((unsigned char)key[0]);

  switch (cmd) {
    case 'P': {
      if (strcmp(val, "1") == 0 || strcasecmp(val, "ON") == 0) {
        cfg.power = 1;
      } else if (strcmp(val, "0") == 0 || strcasecmp(val, "OFF") == 0) {
        cfg.power = 0;
      } else {
        sendErr(source, F("BAD_POWER"));
        return;
      }
      sendStatusToBoth();
      break;
    }
    case 'C':
    case 'T': {
      uint8_t r, g, b;
      if (!parseRGB(val, r, g, b)) {
        sendErr(source, F("BAD_RGB"));
        return;
      }
      cfg.r = r;
      cfg.g = g;
      cfg.b = b;
      cfg.power = 1;
      if (cmd == 'C') {
        cfg.mode = MODE_SOLID;
      }
      sendStatusToBoth();
      break;
    }
    case 'M': {
      uint8_t m = 0;
      if (!parseModeName(val, m)) {
        sendErr(source, F("BAD_MODE"));
        return;
      }
      cfg.mode = m;
      cfg.power = 1;
      if (m == MODE_CUSTOM) {
        resetSeqPlayback(millis());
      } else if (m == MODE_SHUFFLE) {
        pickNextShuffle(millis());
      }
      sendStatusToBoth();
      break;
    }
    case 'B': {
      char* endPtr = nullptr;
      long bVal = strtol(val, &endPtr, 10);
      if (endPtr == val || *endPtr != '\0' || bVal < 0 || bVal > 255) {
        sendErr(source, F("BAD_BRIGHTNESS"));
        return;
      }
      cfg.brightness = (uint8_t)bVal;
      sendStatusToBoth();
      break;
    }
    case 'S': {
      char* endPtr = nullptr;
      long sVal = strtol(val, &endPtr, 10);
      if (endPtr == val || *endPtr != '\0' || sVal < 1 || sVal > 100) {
        sendErr(source, F("BAD_SPEED"));
        return;
      }
      cfg.speed = (uint8_t)sVal;
      sendStatusToBoth();
      break;
    }
    case 'I': {
      if (strcmp(val, "1") == 0) {
        cfg.invertPwm = 1;
      } else if (strcmp(val, "0") == 0) {
        cfg.invertPwm = 0;
      } else {
        sendErr(source, F("BAD_INVERT"));
        return;
      }
      sendStatusToBoth();
      break;
    }
    default:
      sendErr(source, F("UNKNOWN_CMD"));
      break;
  }
}

void pollStream(Stream& stream, char* buf, uint8_t& len, bool isBt) {
  while (stream.available() > 0) {
    char ch = (char)stream.read();
    if (isBt && ((uint8_t)ch < 32 || (uint8_t)ch > 126) && ch != '\r' && ch != '\n') {
      Serial.print(F("[BT_BAD_HEX:0x"));
      if ((uint8_t)ch < 16) Serial.print('0');
      Serial.print((uint8_t)ch, HEX);
      Serial.println(']');
      len = 0; // Discard partial corrupted line so next command parses cleanly
      continue;
    }
    if (ch == '\r' || ch == '\n') {
      if (len > 0) {
        buf[len] = '\0';
        if (isBt) {
          Serial.print(F("[BT_RX] "));
          Serial.println(buf);
        }
        handleCommand(buf, stream);
        len = 0;
      }
    } else if (len < CMD_BUF_SIZE - 1) {
      buf[len++] = ch;
    }
  }
}

void advanceSeqStep(uint32_t now) {
  seqStepStartMs = now;
  seqFrom = seqCurrent;
  uint8_t s = seq.activeSlot;
  uint8_t len = seq.slotLen[s];
  if (seqIdx + 1 < len) {
    seqIdx++;
  } else {
    seqCompletedLoop = true;
    if (seq.slotLoop[s]) {
      seqIdx = 0;
    } else {
      seqDone = true;
    }
  }
}

RGB evalCustomSequence(uint32_t now) {
  uint8_t s = seq.activeSlot;
  uint8_t off = seq.slotOffset[s];
  uint8_t len = seq.slotLen[s];
  if (len == 0) {
    return { cfg.r, cfg.g, cfg.b };
  }
  if (seqDone) {
    return seqCurrent;
  }

  uint8_t safety = 0;
  while (safety < len && !seqDone) {
    safety++;
    const SeqStep& st = seq.steps[off + seqIdx];
    uint32_t durMs = (uint32_t)st.durationDs * 100UL;
    uint32_t elapsed = now - seqStepStartMs;

    if (st.op == OP_SET || durMs == 0) {
      if (st.op != OP_HOLD) {
        seqCurrent = { st.r, st.g, st.b };
        seqFrom = seqCurrent;
      }
      advanceSeqStep(now);
      continue;
    }

    if (elapsed >= durMs) {
      if (st.op == OP_CHANGE_TO) {
        seqCurrent = { st.r, st.g, st.b };
      }
      advanceSeqStep(now);
      continue;
    }

    switch (st.op) {
      case OP_HOLD:
        return seqCurrent;

      case OP_CHANGE_TO: {
        uint8_t t = (uint8_t)((elapsed * 255UL) / durMs);
        seqCurrent = lerpRGB(seqFrom, { st.r, st.g, st.b }, t);
        return seqCurrent;
      }

      case OP_BREATHE: {
        uint8_t wavePos = (uint8_t)(((elapsed * 255UL) / 1800UL) & 0xFFU);
        uint8_t level = triWave8(wavePos);
        uint8_t breath = (uint8_t)(28 + ((uint16_t)level * 227U) / 255U);
        seqCurrent = {
          scale8(st.r, breath),
          scale8(st.g, breath),
          scale8(st.b, breath)
        };
        return seqCurrent;
      }

      case OP_SPARKLE: {
        if (now - seqFxMs >= 45) {
          seqFxMs = now;
          if (fastRandom() > 212) {
            seqSpark = 255;
          }
        }
        if (seqSpark > 18) seqSpark -= 18;
        else seqSpark = 0;
        RGB base = { (uint8_t)(st.r / 2), (uint8_t)(st.g / 2), (uint8_t)(st.b / 2) };
        RGB spark = { 255, 240, 210 };
        seqCurrent = lerpRGB(base, spark, seqSpark);
        return seqCurrent;
      }

      case OP_FLICKER: {
        if (now - seqFxMs >= 65) {
          seqFxMs = now;
          uint8_t target = (uint8_t)(120 + (fastRandom() % 136));
          seqFlicker = (uint8_t)(((uint16_t)seqFlicker * 2 + target) / 3);
        }
        seqCurrent = {
          scale8(st.r, seqFlicker),
          scale8(st.g, seqFlicker),
          scale8(st.b, seqFlicker)
        };
        return seqCurrent;
      }

      default:
        return seqCurrent;
    }
  }
  return seqCurrent;
}

RGB evalBuiltInMode(uint8_t mode, RGB tint, uint32_t now, uint16_t phase16, uint8_t phase8) {
  switch (mode) {
    case MODE_SOLID:
      return tint;

    case MODE_YULE: {
      static const RGB yulePalette[] = {
        { 255, 145, 20 },  // Warm Yule gold
        {  18, 185, 45 },  // Pine evergreen
        { 225,  18, 22 },  // Holly berry red
        { 255, 190, 95 },  // Soft candlelight
        { 255,  95, 10 }   // Amber ember
      };
      return samplePalette(yulePalette, 5, phase16);
    }

    case MODE_FIRE: {
      uint16_t interval = (uint16_t)(120 - cfg.speed);
      if (now - lastStepMs >= interval) {
        lastStepMs = now;
        uint8_t target = (uint8_t)(130 + (fastRandom() % 126));
        fireLevel = (uint8_t)(((uint16_t)fireLevel * 2 + target) / 3);
      }
      uint8_t r = fireLevel;
      uint8_t g = (uint8_t)(((uint16_t)fireLevel * (75 + (fastRandom() % 35))) / 255U);
      uint8_t b = (uint8_t)(fireLevel > 220 ? (fireLevel - 220) / 3 : 0);
      return { r, g, b };
    }

    case MODE_RAINBOW:
      return wheelRGB(phase8);

    case MODE_TWINKLE: {
      uint16_t interval = (uint16_t)(110 - (cfg.speed * 8) / 10);
      if (now - lastStepMs >= interval) {
        lastStepMs = now;
        if (fastRandom() > 218) {
          twinkleSpark = 255;
        }
      }
      if (twinkleSpark > 14) twinkleSpark -= 14;
      else twinkleSpark = 0;
      RGB base = { (uint8_t)(tint.r / 3), (uint8_t)(tint.g / 3), (uint8_t)(tint.b / 3) };
      RGB sparkColor = { 255, 235, 195 };
      return lerpRGB(base, sparkColor, twinkleSpark);
    }

    case MODE_BREATHE: {
      uint8_t level = triWave8(phase8);
      uint8_t breath = (uint8_t)(18 + ((uint16_t)level * 237U) / 255U);
      return { scale8(tint.r, breath), scale8(tint.g, breath), scale8(tint.b, breath) };
    }

    case MODE_AURORA: {
      static const RGB auroraPalette[] = {
        {  10, 220, 120 }, // Borealis emerald
        {   0, 185, 215 }, // Arctic cyan
        {  55,  70, 240 }, // Winter indigo
        { 130,  35, 210 }  // Frost violet
      };
      return samplePalette(auroraPalette, 4, phase16);
    }

    case MODE_CANDY: {
      static const RGB candyPalette[] = {
        { 240,  12,  18 }, // Crimson
        { 255, 210, 175 }, // Warm snow white
        {  15, 195,  45 }, // Evergreen
        { 255, 210, 175 }  // Warm snow white
      };
      return samplePalette(candyPalette, 4, phase16);
    }

    case MODE_CUSTOM:
      return evalCustomSequence(now);

    default:
      return tint;
  }
}

void updateAnimation(uint32_t now) {
  // Run frame updates at ~60 Hz (every 16 ms)
  if (now - lastFrameMs < 16) return;
  uint32_t dt = now - lastFrameMs;
  lastFrameMs = now;

  // Advance smooth 16-bit phase based on speed (1..100)
  uint32_t step = (dt * (uint32_t)(cfg.speed + 8)) / 4;
  phaseAccum += step;
  uint16_t phase16 = (uint16_t)(phaseAccum & 0xFFFFU);
  uint8_t phase8 = (uint8_t)(phase16 >> 8);

  RGB frame;
  if (cfg.mode == MODE_SHUFFLE) {
    uint32_t elapsed = now - shuffleStartMs;
    bool advance = false;
    if (shuffleSubMode == MODE_CUSTOM) {
      if ((seqDone || (seqCompletedLoop && elapsed >= 8000UL)) || elapsed >= shuffleDurationMs) {
        advance = true;
      }
    } else if (elapsed >= shuffleDurationMs) {
      advance = true;
    }
    if (advance) {
      pickNextShuffle(now);
      elapsed = 0;
    }

    frame = evalBuiltInMode(shuffleSubMode, shuffleTint, now, phase16, phase8);
    if (shuffleBlending) {
      if (elapsed < 800UL) {
        uint8_t blendT = (uint8_t)((elapsed * 255UL) / 800UL);
        frame = lerpRGB(shuffleBlendFrom, frame, blendT);
      } else {
        shuffleBlending = false;
      }
    }
    shuffleLastFrame = frame;
  } else {
    frame = evalBuiltInMode(cfg.mode, { cfg.r, cfg.g, cfg.b }, now, phase16, phase8);
  }

  outputRGB(frame);
}

void setup() {
  loadSettings();

  // Pre-set safe OFF level before enabling OUTPUT to prevent a startup flash
  uint8_t offLevel = cfg.invertPwm ? HIGH : LOW;
  digitalWrite(PIN_RED, offLevel);
  digitalWrite(PIN_GREEN, offLevel);
  digitalWrite(PIN_BLUE, offLevel);

  pinMode(PIN_RED, OUTPUT);
  pinMode(PIN_GREEN, OUTPUT);
  pinMode(PIN_BLUE, OUTPUT);

#if USE_GPIO_5V_PIN
  pinMode(PIN_STRIP_5V, OUTPUT);
  digitalWrite(PIN_STRIP_5V, HIGH);
#endif

#if READ_BT_STATE_PIN
  pinMode(PIN_BT_STATE, INPUT);
#endif

  Serial.begin(SERIAL_BAUD);
  btSerial.begin(cfg.btBaud);

  if (cfg.mode == MODE_SHUFFLE) {
    pickNextShuffle(millis());
  }

  // Brief settle & announce initial status
  delay(50);
  sendStatusToBoth();
}

void loop() {
  pollStream(Serial, usbBuf, usbLen, false);
  pollStream(btSerial, btBuf, btLen, true);
  updateAnimation(millis());
}
