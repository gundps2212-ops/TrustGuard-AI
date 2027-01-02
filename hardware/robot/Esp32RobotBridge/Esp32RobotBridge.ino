// TrustGuard local Wi-Fi to Arduino UNO bridge. Target ESP32 DevKit (classic).
#include <WiFi.h>
#include <WebServer.h>
#include <stdio.h>
#include <ctype.h>
#include <string.h>
#include <esp_system.h>

// Enter these locally. Do not commit filled-in credentials to GitHub.
const char* WIFI_NAME = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* ROBOT_TOKEN = "REPLACE_WITH_RANDOM_ALPHANUMERIC_TOKEN";
const int SENSOR_RX=32, SENSOR_TX=33; // Sensor UNO: 9600 baud, separate hardware UART.
const bool REQUIRE_SENSOR_UNO=true; // Set false ONLY for motor-only setup with soil probe physically absent.
const int UNO_RX = 25, UNO_TX = 26; // ESP RX from UNO TX; ESP TX to UNO RX, via level shifter
WebServer server(80);
HardwareSerial Uno(2);
HardwareSerial Sensors(1);
unsigned long requestId = 0;
unsigned long sensorRequestId=0, sensorSeenAt=0, pendingId=0, pendingAt=0, motorStoppedAt=0;
bool sensorSeen=false,motorStopConfirmed=false,probeLock=false;
char pendingDevice=0; int pendingValue=0;
struct SensorData {unsigned long ack;int temp,hum,soil,pct,fire,pir,cam,probe,stowed,ready;} sensor={};
char sensorLine[96];size_t sensorLen=0;bool sensorOverflow=false;
bool freshSensors(){return sensorSeen && millis()-sensorSeenAt<2500;}
bool travelAllowed(){return !REQUIRE_SENSOR_UNO || (freshSensors() && sensor.stowed==1 && !probeLock);}
void serviceSensors(){
  // No waiting on the sensor UNO: the motor UART and watchdog retain priority.
  for(int i=0;i<192 && Sensors.available();++i){char c=Sensors.read();if(c=='\r')continue;
    if(c=='\n'){
      if(!sensorOverflow&&sensorLen){sensorLine[sensorLen]='\0';SensorData v={};int used=0;
        if(sscanf(sensorLine,"T,%lu,%d,%d,%d,%d,%d,%d,%d,%d,%d,%d%n",&v.ack,&v.temp,&v.hum,&v.soil,&v.pct,&v.fire,&v.pir,&v.cam,&v.probe,&v.stowed,&v.ready,&used)==11&&used>0&&sensorLine[used]=='\0'
          &&(v.temp==-9999||(v.temp>=-400&&v.temp<=800))&&(v.hum==-9999||(v.hum>=0&&v.hum<=1000))&&v.soil>=0&&v.soil<=1023&&v.pct>=-1&&v.pct<=100
          &&v.fire>=0&&v.fire<=1&&v.pir>=-1&&v.pir<=1&&v.cam>=20&&v.cam<=160&&v.probe>=0&&v.probe<=180&&v.stowed>=0&&v.stowed<=1&&v.ready>=0&&v.ready<=1&&!(v.stowed&&v.ready)&&(v.ready||v.pct==-1)){
          sensor=v;sensorSeenAt=millis();sensorSeen=true;
          if(pendingId&&v.ack==pendingId){
            // Stow must be acknowledged AND the servo settling time must elapse before travel.
            if(pendingDevice!='P'||pendingValue!=0||v.stowed){if(pendingDevice=='P'&&pendingValue==0)probeLock=false;pendingId=0;}
          }
        }
      }sensorLen=0;sensorOverflow=false;
    }else if(!sensorOverflow){if(sensorLen<sizeof(sensorLine)-1)sensorLine[sensorLen++]=c;else sensorOverflow=true;}
  }
  // A lost command acknowledgment does not unlock the probe interlock. Explicit stow is required.
  if(pendingId&&millis()-pendingAt>=2500)pendingId=0;
}


bool tokenConfigured() {
  String value = ROBOT_TOKEN;
  if (value.length() < 24) return false;
  for (int i=0;i<value.length();i++) if (!isalnum((unsigned char)value[i])) return false;
  return true;
}
bool authorized() {
  if (!server.hasHeader("X-Robot-Token") || server.header("X-Robot-Token") != ROBOT_TOKEN) {
    server.send(403, "application/json", "{\"error\":\"Unauthorized\"}"); return false;
  }
  return true;
}
const char* nameOf(char c) {
  switch(c) {case 'F': return "forward"; case 'B': return "backward"; case 'L': return "left"; case 'R': return "right"; case 'S': return "stop"; default: return nullptr;}
}
const char* phaseOf(char c) {
  switch(c) {case 'I':return "idle";case 'C':return "checking_front";case 'F':return "forward";case 'P':return "reverse_pause";case 'B':return "reversing";case 'L':return "scanning_left";case 'R':return "scanning_right";case 'N':return "recentering";case 'T':return "turning";case 'W':return "waiting";default:return nullptr;}
}
void exchange(char command, int speed) {
  // One serial request, one matching acknowledgment. No retry of movement.
  if(command && command!='S')motorStopConfirmed=false;
  while (Uno.available()) Uno.read();
  unsigned long id = ++requestId;
  char outbound[48];
  if (command) snprintf(outbound,sizeof(outbound),"M,%lu,%c,%d\n",id,command,speed);
  else snprintf(outbound,sizeof(outbound),"Q,%lu\n",id);
  Uno.print(outbound);
  char line[64]; size_t len=0; bool overflow=false;
  unsigned long started=millis();
  while (millis()-started < 220) {
    serviceSensors();
    if (!Uno.available()) {delay(1);continue;}
    char c=Uno.read();
    if(c=='\r') continue;
    if(c=='\n') {
      if(!overflow && len) {
        line[len]='\0';
        unsigned long actual=0; char dir=0, mode=0, phase=0; int pwm=0, cm=0, blocked=0, used=0;
        if(sscanf(line,"S,%lu,%c,%d,%d,%d,%c,%c%n",&actual,&dir,&pwm,&cm,&blocked,&mode,&phase,&used)==7 && used>0 && line[used]=='\0' && actual==id && nameOf(dir) && pwm>=0 && pwm<=65 && ((dir=='S')==(pwm==0)) && (cm==-1 || (cm>=1 && cm<=400)) && (blocked==0 || blocked==1) && (mode=='M' || mode=='A') && phaseOf(phase) && ((mode=='M')==(phase=='I'))) {
          bool nowStopped=(dir=='S'&&mode=='M');
          if(nowStopped&&!motorStopConfirmed)motorStoppedAt=millis();
          motorStopConfirmed=nowStopped;
          char distance[12]; if(cm<0) strcpy(distance,"null"); else snprintf(distance,sizeof(distance),"%d",cm);
          char json[220]; snprintf(json,sizeof(json),"{\"direction\":\"%s\",\"speed\":%d,\"distance_cm\":%s,\"blocked\":%s,\"mode\":\"%s\",\"phase\":\"%s\"}",nameOf(dir),pwm,distance,blocked?"true":"false",mode=='A'?"auto":"manual",phaseOf(phase));
          server.send(200,"application/json",json); return;
        }
      }
      len=0;overflow=false;
    } else if (!overflow) { if (len < sizeof(line)-1) line[len++]=c; else overflow=true; }
  }
  motorStopConfirmed=false;
  // Try to stop immediately if the Arduino acknowledgment was lost. The UNO timeout is independent.
  snprintf(outbound,sizeof(outbound),"M,%lu,S,0\n",++requestId); Uno.print(outbound);
  server.send(502,"application/json","{\"error\":\"Arduino acknowledgment missing\"}");
}
void handleStatus() { if(authorized()) exchange(0,0); }
void handleCommand() {
  if(!authorized()) return;
  String s=server.arg("direction"), p=server.arg("speed");
  char c = s=="forward"?'F':s=="backward"?'B':s=="left"?'L':s=="right"?'R':s=="stop"?'S':s=="auto_start"?'A':s=="auto_keepalive"?'H':0;
  bool valid=p.length()>0 && p.length()<=2;
  for(int i=0;i<p.length();i++) if(!isdigit((unsigned char)p[i])) valid=false;
  int speed=p.toInt();
  if(!c || !valid || (c=='S' ? speed!=0 : (speed<20 || speed>65 || ((c=='A'||c=='H')&&speed>40)))) {server.send(400,"application/json","{\"error\":\"Invalid command\"}");return;}
  serviceSensors();
  if(c!='S'&&!travelAllowed()){
    motorStopConfirmed=false;char halt[40];snprintf(halt,sizeof(halt),"M,%lu,S,0\n",++requestId);Uno.print(halt);
    server.send(409,"application/json","{\"error\":\"Sensor UNO offline or soil probe not stowed\"}");return;
  }
  exchange(c,speed);
}

void jsonNumber(char* out,size_t size,int value,int invalid){if(value==invalid)strcpy(out,"null");else snprintf(out,size,"%d",value);}
void handleSensors(){
  if(!authorized())return;
  serviceSensors();
  if(!freshSensors()){server.send(503,"application/json","{\"error\":\"Sensor UNO offline. Check UART wiring and 9600 baud.\"}");return;}
  char t[12],h[12],pct[12];jsonNumber(t,sizeof(t),sensor.temp,-9999);jsonNumber(h,sizeof(h),sensor.hum,-9999);jsonNumber(pct,sizeof(pct),sensor.pct,-1);
  char json[400];snprintf(json,sizeof(json),"{\"temp_tenths\":%s,\"humidity_tenths\":%s,\"soil_raw\":%d,\"soil_percent\":%s,\"fire\":%s,\"motion\":%s,\"camera_angle\":%d,\"probe_angle\":%d,\"probe_stowed\":%s,\"probe_ready\":%s,\"travel_allowed\":%s,\"last_ack\":%lu,\"pending_id\":%lu}",t,h,sensor.soil,pct,sensor.fire?"true":"false",sensor.pir<0?"null":sensor.pir?"true":"false",sensor.cam,sensor.probe,sensor.stowed?"true":"false",sensor.ready?"true":"false",travelAllowed()?"true":"false",sensor.ack,pendingId);
  server.send(200,"application/json",json);
}
void handleServo(){
  if(!authorized())return;
  serviceSensors();
  if(!freshSensors()){server.send(503,"application/json","{\"error\":\"Sensor UNO offline\"}");return;}
  if(!motorStopConfirmed||millis()-motorStoppedAt<500||pendingId){server.send(409,"application/json","{\"error\":\"Stop the robot and wait for a settled, acknowledged stop before using servos\"}");return;}
  String device=server.arg("device"),v=server.arg("value");bool valid=v.length()>0&&v.length()<=3;
  for(int i=0;i<v.length();i++)if(!isdigit((unsigned char)v[i]))valid=false;
  int value=v.toInt();char c=device=="camera"?'C':device=="probe"?'P':0;
  if(!valid||!c||(c=='C'&&(value<20||value>160))||(c=='P'&&value!=0&&value!=1)){server.send(400,"application/json","{\"error\":\"Invalid servo command\"}");return;}
  if(c=='P')probeLock=true;
  pendingId=++sensorRequestId;if(!pendingId)pendingId=++sensorRequestId;
  pendingAt=millis();pendingDevice=c;pendingValue=value;
  char line[40];snprintf(line,sizeof(line),"C,%lu,%c,%d\n",pendingId,c,value);Sensors.print(line);
  char response[54];snprintf(response,sizeof(response),"{\"command_id\":%lu,\"status\":\"pending\"}",pendingId);server.send(202,"application/json",response);
}

void setup() {
  sensorRequestId=esp_random(); // avoid reusing an earlier UNO acknowledgment after bridge reboot
  Serial.begin(115200); Uno.begin(115200,SERIAL_8N1,UNO_RX,UNO_TX); Sensors.begin(9600,SERIAL_8N1,SENSOR_RX,SENSOR_TX);
  if(!tokenConfigured()) {Serial.println("Set a random alphanumeric ROBOT_TOKEN (24+ characters) before use.");return;}
  WiFi.mode(WIFI_STA); WiFi.setAutoReconnect(true); WiFi.begin(WIFI_NAME,WIFI_PASSWORD);
  const char* headers[]={"X-Robot-Token"}; server.collectHeaders(headers,1);
  server.on("/status",HTTP_GET,handleStatus);server.on("/command",HTTP_POST,handleCommand);
  server.on("/sensors/status",HTTP_GET,handleSensors);server.on("/sensors/servo",HTTP_POST,handleServo);
  server.begin(); Serial.println("Waiting for Wi-Fi. Motor commands remain idle.");
}
void loop() {
  serviceSensors();
  if(!tokenConfigured()) {delay(500);return;}
  static bool wasConnected=false;
  bool connected=WiFi.status()==WL_CONNECTED;
  if(connected && !wasConnected) {Serial.print("Robot bridge IP: ");Serial.println(WiFi.localIP());}
  if(!connected && wasConnected) {motorStopConfirmed=false;char s[40];snprintf(s,sizeof(s),"M,%lu,S,0\n",++requestId);Uno.print(s);}
  wasConnected=connected;
  if(connected) server.handleClient();
  delay(1);
}
