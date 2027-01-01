// TrustGuard manual robot controller: Arduino UNO + two L298N modules.
// Disconnect UNO D0/D1 from ESP32 while uploading. See ROBOT_SETUP.md.
#include <Servo.h>
#include <stdio.h>
#include <string.h>

const uint8_t LEFT_EN = 5, LEFT_IN_A = 7, LEFT_IN_B = 8;
const uint8_t RIGHT_EN = 6, RIGHT_IN_A = 9, RIGHT_IN_B = 10;
const uint8_t TRIG = 11, ECHO = 12, SERVO_PIN = 3;
// Set true if the tested side spins backwards while the wheels are raised.
const bool INVERT_LEFT = false, INVERT_RIGHT = false;
const unsigned long COMMAND_TIMEOUT_MS = 650;
const unsigned long SENSOR_PERIOD_MS = 100;
const int STOP_DISTANCE_CM = 30;
const int MIN_SPEED = 20, MAX_SPEED = 65;
Servo scanServo;
char direction = 'S';
int appliedSpeed = 0, distanceCm = -1;
unsigned long lastCommand = 0, lastSensor = 0, lastStop = 0;
char line[48];
uint8_t lineLength = 0;
bool discardLine = false;

bool blocked() { return distanceCm < 0 || distanceCm <= STOP_DISTANCE_CM; }
void stopMotors() {
  analogWrite(LEFT_EN, 0); analogWrite(RIGHT_EN, 0);
  digitalWrite(LEFT_IN_A, LOW); digitalWrite(LEFT_IN_B, LOW);
  digitalWrite(RIGHT_IN_A, LOW); digitalWrite(RIGHT_IN_B, LOW);
  if (direction != 'S') lastStop = millis();
  direction = 'S'; appliedSpeed = 0;
}
void side(uint8_t ena, uint8_t a, uint8_t b, int signedSpeed, bool invert) {
  if (invert) signedSpeed = -signedSpeed;
  digitalWrite(a, signedSpeed > 0 ? HIGH : LOW);
  digitalWrite(b, signedSpeed < 0 ? HIGH : LOW);
  analogWrite(ena, abs(signedSpeed) * 255L / 100);
}
void moveMotors(char d, int speed) {
  if (d == 'S') { stopMotors(); return; }
  if (speed < MIN_SPEED || speed > MAX_SPEED || (d == 'F' && blocked())) { stopMotors(); return; }
  // Never reverse a powered motor directly. Require another deliberate command.
  if (direction != 'S' && direction != d) { stopMotors(); return; }
  if (direction == 'S' && millis() - lastStop < 100) return;
  int l, r;
  switch(d) {
    case 'F': l = speed; r = speed; break;
    case 'B': l = -speed; r = -speed; break;
    case 'L': l = -speed; r = speed; break;
    case 'R': l = speed; r = -speed; break;
    default: stopMotors(); return;
  }
  side(LEFT_EN, LEFT_IN_A, LEFT_IN_B, l, INVERT_LEFT);
  side(RIGHT_EN, RIGHT_IN_A, RIGHT_IN_B, r, INVERT_RIGHT);
  direction = d; appliedSpeed = speed; lastCommand = millis();
}
void sampleDistance() {
  if (millis() - lastSensor < SENSOR_PERIOD_MS) return;
  lastSensor = millis();
  digitalWrite(TRIG, LOW); delayMicroseconds(3);
  digitalWrite(TRIG, HIGH); delayMicroseconds(10); digitalWrite(TRIG, LOW);
  unsigned long us = pulseIn(ECHO, HIGH, 24000UL);
  int cm = us / 58UL;
  distanceCm = (us && cm >= 2 && cm <= 400) ? cm : -1;
  if (direction == 'F' && blocked()) stopMotors();
}
void reply(unsigned long id) {
  Serial.print(F("S,")); Serial.print(id); Serial.print(','); Serial.print(direction);
  Serial.print(','); Serial.print(appliedSpeed); Serial.print(','); Serial.print(distanceCm);
  Serial.print(','); Serial.println(blocked() ? 1 : 0);
}
void parseLine() {
  unsigned long id = 0;
  char d = 0;
  int speed = 0, consumed = 0;
  if (sscanf(line, "Q,%lu%n", &id, &consumed) == 1 && consumed > 0 && line[consumed] == '\0') { reply(id); return; }
  consumed = 0;
  if (sscanf(line, "M,%lu,%c,%d%n", &id, &d, &speed, &consumed) == 3 && consumed > 0 && line[consumed] == '\0') {
    if (strchr("FBLRS", d) && d != '\0' && ((d == 'S' && speed == 0) || (d != 'S' && speed >= MIN_SPEED && speed <= MAX_SPEED))) {
      moveMotors(d, speed); reply(id); return;
    }
  }
  stopMotors(); // Malformed serial input never causes motion.
}
void readSerial() {
  // Bound work in one pass so input flooding cannot starve the motor timeout.
  for (uint8_t i = 0; i < 48 && Serial.available(); ++i) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c == '\n') {
      if (!discardLine && lineLength) { line[lineLength] = '\0'; parseLine(); }
      lineLength = 0; discardLine = false;
    } else if (!discardLine) {
      if (lineLength < sizeof(line) - 1 && c >= 32 && c <= 126) line[lineLength++] = c;
      else { discardLine = true; lineLength = 0; stopMotors(); }
    }
  }
}
void setup() {
  // ENA/ENB jumpers MUST be removed; external pulldowns keep enables low during reset.
  const uint8_t outputs[] = {LEFT_EN, RIGHT_EN, LEFT_IN_A, LEFT_IN_B, RIGHT_IN_A, RIGHT_IN_B, TRIG};
  for (uint8_t pin : outputs) { digitalWrite(pin, LOW); pinMode(pin, OUTPUT); }
  pinMode(ECHO, INPUT); stopMotors(); lastStop = millis();
  scanServo.attach(SERVO_PIN); scanServo.write(90); // front-facing sensor; verify its physical alignment
  Serial.begin(115200);
}
void loop() {
  if (direction != 'S' && millis() - lastCommand >= COMMAND_TIMEOUT_MS) stopMotors();
  sampleDistance();
  readSerial();
}
