// Arduino UNO #2: environment sensors + camera pan + soil probe lift.
// UART to ESP32 GPIO32/33 via 5V/3.3V UART translator. No motor driver commands.
#include <Servo.h>
#include <DHT.h>  // DHT sensor library by Adafruit + Adafruit Unified Sensor
#include <math.h>
#include <stdio.h>

const uint8_t FIRE_PIN=2, PIR_PIN=3, DHT_PIN=4, CAMERA_SERVO_PIN=5, PROBE_SERVO_PIN=6, SOIL_PIN=A0;
#define DHT_MODEL DHT11 // Change to DHT22 if that is the installed sensor.
const bool FIRE_ACTIVE_LOW=true; // Check your module's digital output polarity before use.
const int CAMERA_MIN=20, CAMERA_MAX=160, PROBE_STOW=20, PROBE_DEPLOY=80; // CALIBRATE with linkage disconnected!
const int SOIL_DRY_RAW=-1, SOIL_WET_RAW=-1; // Record dry/wet readings, then set these (0..1023). -1 = no %.
const unsigned long SERVO_SETTLE_MS=1000, PIR_WARMUP_MS=45000, DHT_PERIOD_MS=2500, TELEMETRY_MS=500;
DHT dht(DHT_PIN,DHT_MODEL);
Servo cameraServo,probeServo;
int cameraAngle=90,probeAngle=PROBE_STOW,temp10=-9999,humidity10=-9999,soilRaw=0;
unsigned long bootAt=0,lastDht=0,lastTelemetry=0,probeMovedAt=0,lastAck=0;
char line[40];uint8_t lineLength=0;bool discardLine=false;

bool probeSettled(){return millis()-probeMovedAt>=SERVO_SETTLE_MS;}
bool probeStowed(){return probeAngle==PROBE_STOW && probeSettled();}
bool probeReady(){return probeAngle==PROBE_DEPLOY && probeSettled();}
int soilPercent(){
  int dry=SOIL_DRY_RAW,wet=SOIL_WET_RAW;
  if(!probeReady()||dry<0||dry>1023||wet<0||wet>1023||dry==wet)return -1;
  long pct=(long)(soilRaw-dry)*100L/(wet-dry);
  return pct<0?0:pct>100?100:(int)pct;
}
void readClimate(){
  if(millis()-lastDht<DHT_PERIOD_MS)return;
  lastDht=millis();float t=dht.readTemperature(),h=dht.readHumidity();
  temp10=(!isnan(t)&&t>=-40&&t<=80)?(int)round(t*10):-9999;
  humidity10=(!isnan(h)&&h>=0&&h<=100)?(int)round(h*10):-9999;
}
void sendTelemetry(){
  // Value is a commanded servo angle, not measured physical position.
  soilRaw=analogRead(SOIL_PIN);
  int fire=(digitalRead(FIRE_PIN)==(FIRE_ACTIVE_LOW?LOW:HIGH))?1:0;
  int pir=millis()-bootAt<PIR_WARMUP_MS?-1:(digitalRead(PIR_PIN)==HIGH?1:0);
  char packet[96];
  snprintf(packet,sizeof(packet),"T,%lu,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d\n",lastAck,temp10,humidity10,soilRaw,soilPercent(),fire,pir,cameraAngle,probeAngle,probeStowed()?1:0,probeReady()?1:0);
  Serial.print(packet); lastTelemetry=millis();
}
void parseLine(){
  unsigned long id=0;char device=0;int value=0,consumed=0;
  if(sscanf(line,"C,%lu,%c,%d%n",&id,&device,&value,&consumed)!=3||consumed<=0||line[consumed]!='\0'||id==0)return;
  if(device=='C'&&value>=CAMERA_MIN&&value<=CAMERA_MAX){cameraAngle=value;cameraServo.write(cameraAngle);}
  else if(device=='P'&&(value==0||value==1)){
    probeAngle=value==0?PROBE_STOW:PROBE_DEPLOY;probeServo.write(probeAngle);probeMovedAt=millis();
  }else return;
  lastAck=id;sendTelemetry();
}
void readCommands(){
  for(uint8_t i=0;i<40&&Serial.available();++i){char c=Serial.read();if(c=='\r')continue;
    if(c=='\n'){if(!discardLine&&lineLength){line[lineLength]='\0';parseLine();}lineLength=0;discardLine=false;}
    else if(!discardLine){if(lineLength<sizeof(line)-1&&c>=32&&c<=126)line[lineLength++]=c;else{lineLength=0;discardLine=true;}}
  }
}
void setup(){
  pinMode(FIRE_PIN,INPUT);pinMode(PIR_PIN,INPUT);pinMode(SOIL_PIN,INPUT);dht.begin();
  cameraServo.write(cameraAngle);probeServo.write(probeAngle); // preload before attaching
  cameraServo.attach(CAMERA_SERVO_PIN);probeServo.attach(PROBE_SERVO_PIN);
  bootAt=millis();probeMovedAt=bootAt;lastDht=bootAt;Serial.begin(9600);
}
void loop(){
  readCommands();readClimate();readCommands();
  if(millis()-lastTelemetry>=TELEMETRY_MS)sendTelemetry();
}
