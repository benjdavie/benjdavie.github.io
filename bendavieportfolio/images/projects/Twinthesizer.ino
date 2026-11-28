/*
  MIND MELD  -  the instrument that takes two brains to play
  ---------------------------------------------------------
  Player 1 (HAND):    hand in front of the ultrasonic sensor.
                      Closer = lower, farther = higher.
  Player 2 (BUTTONS):

    Button 1 (pin 2) - PLAY   : hold to play the note
    Button 2 (pin 3) - OCTAVE : hold to play one octave higher
                                (also works together with the arpeggiator)
    Button 3 (pin 4) - DRUMS  : TAP  = drums on / off
                                HOLD = beat builder: while it's held, the
                                       hand height adds or removes drum parts
                                       (low hand = just a kick,
                                        high hand = the full beat).
                                       Let go to lock it in.
    Button 4 (pin 5) - ARP    : hold to play a MAJOR 7th arpeggio
                                (root - 3rd - 5th - 7th - octave) built on
                                the hand's note. Stays in time with the drums.

  Knob (A0): tempo for the drums AND the arpeggiator (70 - 180 BPM).
  Pin 13 LED: on when the hand is in range, blinks while building a beat.

  Wiring (Arduino Mega or Uno):
    HC-SR04  VCC -> 5V   GND -> GND   Trig -> 9   Echo -> 10
    Passive buzzer: pin 8 -> 100 ohm resistor -> buzzer (+), buzzer (-) -> GND
    Buttons: each between its pin (2,3,4,5) and GND
    Potentiometer: outer legs -> 5V and GND, middle leg -> A0
*/

const int TRIG_PIN = 9;
const int ECHO_PIN = 10;
const int BUZZER_PIN = 8;
const int LED_PIN = 13;
const int POT_PIN = A0;
const int PLAY_PIN = 2;
const int OCTAVE_PIN = 3;
const int DRUM_PIN = 4;
const int ARP_PIN = 5;

// C major pentatonic across two octaves: every note sounds good together
const int SCALE[] = {262, 294, 330, 392, 440, 523, 587, 659, 784, 880, 1047};
const int NUM_NOTES = sizeof(SCALE) / sizeof(SCALE[0]);

// Hand range for Player 1, in centimeters
const int MIN_CM = 3;
const int MAX_CM = 60;

// ---------- Sensor ----------
int noteIndex = -1;            // -1 = no hand
int handCm = -1;
float smoothedCm = 0;
unsigned long lastPing = 0;

// ---------- Buzzer ----------
unsigned int currentFreq = 0;

// ---------- Tempo clock (shared by drums and arpeggiator) ----------
// One step = a 16th note
int step16 = 0;
unsigned long lastStep = 0;

// ---------- Drums ----------
// 5 levels, each one adds more parts. Columns are the 16 steps of one bar.
// K = kick, S = snare, H = hi-hat, . = rest
const char DRUM_LEVELS[5][17] = {
  "K.......K.......",   // 1: just a kick
  "K...S...K...S...",   // 2: + snare
  "K.H.S.H.K.H.S.H.",   // 3: + hi-hats
  "K.H.S.HKK.H.S.HK",   // 4: + extra kicks
  "KHHHSHHKKHHHSSSS",   // 5: everything + snare roll
};
bool drumsOn = false;
int drumLevel = 2;              // 0..4 (shown to you as 1..5)

// Button 3 tap / hold detection
bool drumBtnDown = false;
bool beatBuilding = false;
unsigned long drumBtnTime = 0;
const unsigned long HOLD_MS = 400;

// ---------- Arpeggiator: major 7th chord ----------
// Semitones 0, 4, 7, 11, 12 as frequency ratios, played up then back down
const float ARP_RATIOS[8] = {1.0, 1.2599, 1.4983, 1.8877, 2.0, 1.8877, 1.4983, 1.2599};

int readDistanceCm() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  unsigned long duration = pulseIn(ECHO_PIN, HIGH, 25000);
  if (duration == 0) return -1;
  return duration / 58;
}

// Only re-trigger the buzzer when the frequency changes (prevents clicking)
void play(unsigned int freq) {
  if (freq == currentFreq) return;
  currentFreq = freq;
  if (freq == 0) noTone(BUZZER_PIN);
  else tone(BUZZER_PIN, freq);
}

void setup() {
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(LED_PIN, OUTPUT);
  pinMode(PLAY_PIN, INPUT_PULLUP);
  pinMode(OCTAVE_PIN, INPUT_PULLUP);
  pinMode(DRUM_PIN, INPUT_PULLUP);
  pinMode(ARP_PIN, INPUT_PULLUP);
  Serial.begin(9600);
  randomSeed(analogRead(A5));

  // hello!
  play(660); delay(70); play(0); delay(30); play(880); delay(70); play(0);
  Serial.println("Mind Meld ready! Two brains required.");
}

void loop() {
  unsigned long now = millis();

  // ================= PLAYER 1: hand distance =================
  if (now - lastPing >= 60) {
    lastPing = now;
    int cm = readDistanceCm();
    if (cm >= MIN_CM && cm <= MAX_CM) {
      smoothedCm = (noteIndex < 0) ? cm : smoothedCm * 0.7 + cm * 0.3;
      handCm = (int)smoothedCm;
      int idx = map(handCm, MIN_CM, MAX_CM, 0, NUM_NOTES - 1);
      noteIndex = constrain(idx, 0, NUM_NOTES - 1);
    } else {
      noteIndex = -1;
      handCm = -1;
    }
    now = millis();   // the sensor read takes a few ms
  }

  // ================= Tempo clock =================
  int bpm = map(analogRead(POT_PIN), 0, 1023, 70, 180);
  unsigned long stepMs = 15000UL / bpm;           // 16th note length
  if (now - lastStep >= stepMs) {
    lastStep += stepMs;
    if (now - lastStep > stepMs) lastStep = now;  // catch up after a pause
    step16 = (step16 + 1) % 16;
  }

  // ================= PLAYER 2: buttons =================
  bool playDown   = digitalRead(PLAY_PIN) == LOW;
  bool octaveDown = digitalRead(OCTAVE_PIN) == LOW;
  bool arpDown    = digitalRead(ARP_PIN) == LOW;
  bool drumDown   = digitalRead(DRUM_PIN) == LOW;

  // --- Button 3: tap = on/off, hold = beat builder ---
  if (drumDown && !drumBtnDown && now - drumBtnTime > 40) {        // pressed
    drumBtnDown = true;
    drumBtnTime = now;
  } else if (!drumDown && drumBtnDown && now - drumBtnTime > 40) { // released
    drumBtnDown = false;
    if (beatBuilding) {
      beatBuilding = false;
      Serial.print("Beat locked in: level ");
      Serial.println(drumLevel + 1);
    } else {
      drumsOn = !drumsOn;
      if (drumsOn) { step16 = 0; lastStep = now; }
      Serial.println(drumsOn ? "Drums ON" : "Drums OFF");
    }
    drumBtnTime = now;
  }
  if (drumBtnDown && !beatBuilding && now - drumBtnTime >= HOLD_MS) {
    beatBuilding = true;
    if (!drumsOn) { drumsOn = true; step16 = 0; lastStep = now; }
    Serial.println("Beat builder: raise or lower the hand!");
  }
  if (beatBuilding && handCm > 0) {
    int lvl = constrain(map(handCm, MIN_CM, MAX_CM, 0, 4), 0, 4);
    if (lvl != drumLevel) {
      drumLevel = lvl;
      Serial.print("Drum level: ");
      Serial.println(drumLevel + 1);
    }
  }

  unsigned long t = now - lastStep;               // ms into the current step

  // ================= What should each part play? =================

  // Drums
  unsigned int drumFreq = 0;
  if (drumsOn) {
    char hit = DRUM_LEVELS[drumLevel][step16];
    if (hit == 'K' && t < 45) {
      drumFreq = 300 - (t * 5);                   // thump: quick pitch drop
    } else if (hit == 'S' && t < 35) {
      drumFreq = random(800, 3500);               // snare: noisy crackle
    } else if (hit == 'H' && t < 12) {
      drumFreq = random(5000, 8000);              // hi-hat: tiny tick
    }
  }

  // Melody: the hand is busy with drums while building a beat
  unsigned int noteFreq = 0;
  if (noteIndex >= 0 && !beatBuilding) {
    unsigned int root = SCALE[noteIndex];
    if (octaveDown) root *= 2;
    if (arpDown) {
      // one chord note per 16th step, in time with the drums
      noteFreq = (unsigned int)(root * ARP_RATIOS[step16 % 8]);
      if (t > stepMs * 3 / 4) noteFreq = 0;       // tiny gap = plucky sound
    } else if (playDown || octaveDown) {
      noteFreq = root;
    }
  }

  // ================= Mix onto the one buzzer =================
  // Drum hits are short, so they cut in on top of the melody.
  play(drumFreq ? drumFreq : noteFreq);

  // ================= LED =================
  if (beatBuilding) {
    digitalWrite(LED_PIN, (now / 100) % 2);       // fast blink = building
  } else {
    digitalWrite(LED_PIN, noteIndex >= 0 ? HIGH : LOW);
  }
}
