// TrustGuard dual-mode robot: Arduino UNO + two L298N modules.
// Existing motor, ultrasonic and servo wiring. Always starts STOPPED.
// Disconnect UNO D0/D1 from DevKit while uploading. See ROBOT_SETUP.md.
#include <Servo.h>
#include <stdio.h>
#include <string.h>

const uint8_t ENA1 = 3, IN1 = 2, IN2 = 4, IN3 = 7, IN4 = 8, ENB1 = 5;
const uint8_t ENA2 = 6, IN5 = 9, IN6 = 10, IN7 = 12, IN8 = 13, ENB2 = 11;
const uint8_t TRIG = A1, ECHO = A2, SERVO_PIN = A0;
const bool INVERT_LEFT = false, INVERT_RIGHT = false;
const unsigned long COMMAND_TIMEOUT_MS = 650, SENSOR_PERIOD_MS = 100;
const unsigned long SERVO_SETTLE_MS = 500, REVERSE_MS = 300, TURN_MS = 350, WAIT_MS = 800;
const int STOP_DISTANCE_CM = 35, SIDE_DISTANCE_CM = 40;
const int MIN_SPEED = 20, MAX_SPEED = 65, AUTO_MAX_SPEED = 40;
Servo scanServo;
char direction = 'S';
int appliedSpeed = 0, distanceCm = -1;
unsigned long lastCommand = 0, lastSensor = 0, lastStop = 0, servoMovedAt = 0;
int servoAngle = 90;
bool automatic = false, reversed = false, autoRenewed = false;
int autoSpeed = 35, leftDistance = -1, rightDistance = -1;
char turnDirection = 'S';
// Fixed phase codes are also sent to the bridge for live telemetry.
enum Phase { IDLE, CENTER, FORWARD, REVERSE_PAUSE, REVERSE, SCAN_LEFT, SCAN_RIGHT, RECENTER, TURN, WAIT };
Phase phase = IDLE;
unsigned long phaseStarted = 0;
char line[48]; uint8_t lineLength = 0; bool discardLine = false;

char phaseCode() {
  switch(phase) {case CENTER:return 'C'; case FORWARD:return 'F'; case REVERSE_PAUSE:return 'P';
    case REVERSE:return 'B'; case SCAN_LEFT:return 'L'; case SCAN_RIGHT:return 'R';
    case RECENTER:return 'N'; case TURN:return 'T'; case WAIT:return 'W'; default:return 'I';}
}
bool blocked() { return distanceCm < 0 || distanceCm <= STOP_DISTANCE_CM; }
void stopMotors() {
  analogWrite(ENA1, 0); analogWrite(ENB1, 0); analogWrite(ENA2, 0); analogWrite(ENB2, 0);
  const uint8_t inputs[] = {IN1, IN2, IN3, IN4, IN5, IN6, IN7, IN8};
  for (uint8_t pin : inputs) digitalWrite(pin, LOW);
  if (direction != 'S') lastStop = millis();
  direction = 'S'; appliedSpeed = 0;
}
void setServo(int angle) {
  if (servoAngle == angle) return;
  scanServo.write(angle); servoAngle = angle; servoMovedAt = millis();
  distanceCm = -1; // A sideways or unsettled measurement is never front distance.
}
void setPhase(Phase value); // explicit prototype for Arduino sketch preprocessing
void setPhase(Phase value) { phase = value; phaseStarted = millis(); }
void cancelDrive() {
  stopMotors(); automatic = false; autoRenewed = false; setPhase(IDLE); setServo(90); reversed = false;
}
void side(uint8_t ena, uint8_t enb, uint8_t a, uint8_t b, uint8_t c, uint8_t d, int signedSpeed, bool invert) {
  if (invert) signedSpeed = -signedSpeed;
  digitalWrite(a, signedSpeed > 0 ? HIGH : LOW); digitalWrite(b, signedSpeed < 0 ? HIGH : LOW);
  digitalWrite(c, signedSpeed > 0 ? HIGH : LOW); digitalWrite(d, signedSpeed < 0 ? HIGH : LOW);
  int pwm = abs(signedSpeed) * 255L / 100;
  analogWrite(ena, pwm); analogWrite(enb, pwm);
}
bool applyMotion(char d, int speed) {
  if (d == 'S') { stopMotors(); return true; }
  if (speed < MIN_SPEED || speed > MAX_SPEED || (d == 'F' && blocked())) { stopMotors(); return false; }
  if (direction != 'S' && direction != d) { stopMotors(); return false; }
  if (direction == 'S' && millis() - lastStop < 100) return false;
  int l, r;
  switch(d) {case 'F':l=speed;r=speed;break;case 'B':l=-speed;r=-speed;break;
    case 'L':l=-speed;r=speed;break;case 'R':l=speed;r=-speed;break;default:stopMotors();return false;}
  side(ENA1, ENB1, IN1, IN2, IN3, IN4, l, INVERT_LEFT);
  side(ENA2, ENB2, IN5, IN6, IN7, IN8, r, INVERT_RIGHT);
  direction=d; appliedSpeed=speed; return true;
}
int readDistance() {
  digitalWrite(TRIG, LOW); delayMicroseconds(3); digitalWrite(TRIG, HIGH); delayMicroseconds(10); digitalWrite(TRIG, LOW);
  unsigned long us = pulseIn(ECHO, HIGH, 24000UL); int cm = us / 58UL;
  return (us && cm >= 2 && cm <= 400) ? cm : -1;
}
bool servoSettled() { return millis() - servoMovedAt >= SERVO_SETTLE_MS; }
void sampleFront() {
  if (servoAngle != 90 || !servoSettled() || millis()-lastSensor<SENSOR_PERIOD_MS) return;
  lastSensor=millis(); distanceCm=readDistance();
  if (direction=='F' && blocked()) stopMotors();
}
void scanLeft() { stopMotors(); setServo(150); setPhase(SCAN_LEFT); }
void waitClear() { stopMotors(); setServo(90); setPhase(WAIT); }
void obstacle() {
  stopMotors();
  if (distanceCm < 0) { waitClear(); return; } // No echo is not proof of a clear path.
  if (!reversed) setPhase(REVERSE_PAUSE); else scanLeft();
}
void startAuto(int speed) {
  if (automatic || direction!='S') { cancelDrive(); return; }
  autoSpeed = speed > AUTO_MAX_SPEED ? AUTO_MAX_SPEED : speed;
  automatic=true; autoRenewed=false; reversed=false; lastCommand=millis(); distanceCm=-1;
  setServo(90); setPhase(CENTER);
}
void tickAuto() {
  if (!automatic) return;
  unsigned long elapsed=millis()-phaseStarted;
  switch(phase) {
    case CENTER:
      if (!autoRenewed || elapsed < SERVO_SETTLE_MS || !servoSettled()) break;
      distanceCm=readDistance(); lastSensor=millis();
      if (blocked()) obstacle();
      else if (applyMotion('F',autoSpeed)) {reversed=false;setPhase(FORWARD);} else waitClear();
      break;
    case FORWARD:
      sampleFront(); if (blocked()) obstacle(); break;
    case REVERSE_PAUSE:
      if (elapsed>=150) {
        if (applyMotion('B',autoSpeed)) {reversed=true;setPhase(REVERSE);} else waitClear();
      } break;
    case REVERSE:
      if (elapsed>=REVERSE_MS) scanLeft();
      break;
    case SCAN_LEFT:
      if (servoSettled()) {leftDistance=readDistance();setServo(30);setPhase(SCAN_RIGHT);} break;
    case SCAN_RIGHT:
      if (servoSettled()) {rightDistance=readDistance();setServo(90);setPhase(RECENTER);} break;
    case RECENTER:
      if (!servoSettled()) break;
      // Require an actual valid side echo; never interpret a missing reading as safe.
      if (leftDistance>=SIDE_DISTANCE_CM && leftDistance>=rightDistance) turnDirection='L';
      else if (rightDistance>=SIDE_DISTANCE_CM) turnDirection='R';
      else {waitClear();break;}
      if (applyMotion(turnDirection,autoSpeed)) setPhase(TURN); else waitClear();
      break;
    case TURN:
      if (elapsed>=TURN_MS) {stopMotors();setPhase(CENTER);} break;
    case WAIT:
      if (elapsed>=WAIT_MS) setPhase(CENTER);
      break;
    default: cancelDrive(); break;
  }
}
void reply(unsigned long id) {
  Serial.print(F("S,")); Serial.print(id); Serial.print(','); Serial.print(direction);
  Serial.print(','); Serial.print(appliedSpeed); Serial.print(','); Serial.print(distanceCm);
  Serial.print(','); Serial.print(blocked()?1:0); Serial.print(','); Serial.print(automatic?'A':'M');
  Serial.print(','); Serial.println(phaseCode());
}
void parseLine() {
  unsigned long id=0; char d=0; int speed=0, consumed=0;
  if (sscanf(line,"Q,%lu%n",&id,&consumed)==1 && consumed>0 && line[consumed]=='\0') {reply(id);return;}
  consumed=0;
  if (sscanf(line,"M,%lu,%c,%d%n",&id,&d,&speed,&consumed)==3 && consumed>0 && line[consumed]=='\0') {
    if (d=='S' && speed==0) {cancelDrive();reply(id);return;}
    if (strchr("FBLRAH",d) && d!='\0' && speed>=MIN_SPEED && speed<=MAX_SPEED) {
      if (d=='A') startAuto(speed); // Only an explicit start enters Auto.
      else if (d=='H') {if (automatic) {lastCommand=millis();autoRenewed=true;}} // Expired Auto never restarts from a heartbeat.
      else if (automatic) cancelDrive(); // Must stop before changing mode.
      else if (applyMotion(d,speed)) lastCommand=millis();
      reply(id);return;
    }
  }
  cancelDrive();
}
void readSerial() {
  for (uint8_t i=0;i<48 && Serial.available();++i) {
    char c=Serial.read(); if(c=='\r')continue;
    if(c=='\n') {if(!discardLine && lineLength){line[lineLength]='\0';parseLine();}lineLength=0;discardLine=false;}
    else if(!discardLine) {if(lineLength<sizeof(line)-1 && c>=32 && c<=126)line[lineLength++]=c;
      else {discardLine=true;lineLength=0;cancelDrive();}}
  }
}
void setup() {
  const uint8_t outputs[]={ENA1,ENB1,ENA2,ENB2,IN1,IN2,IN3,IN4,IN5,IN6,IN7,IN8,TRIG};
  for(uint8_t pin:outputs){digitalWrite(pin,LOW);pinMode(pin,OUTPUT);}
  pinMode(ECHO,INPUT);stopMotors();lastStop=millis();
  scanServo.attach(SERVO_PIN);scanServo.write(90);servoMovedAt=millis();
  Serial.begin(115200); // No autonomous drive at boot.
}
void loop() {
  // Even during scanning/turning, missing remote heartbeat cancels all motor action.
  if ((automatic||direction!='S') && millis()-lastCommand>=COMMAND_TIMEOUT_MS) cancelDrive();
  readSerial();
  if (automatic) tickAuto(); else sampleFront();
}
