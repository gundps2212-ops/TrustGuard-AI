// TrustGuard local Wi-Fi to Arduino UNO bridge. Target ESP32 DevKit (classic).
#include <WiFi.h>
#include <WebServer.h>
#include <stdio.h>
#include <ctype.h>
#include <string.h>

// Enter these locally. Do not commit filled-in credentials to GitHub.
const char* WIFI_NAME = "YOUR_WIFI_NAME";
const char* WIFI_PASSWORD = "YOUR_WIFI_PASSWORD";
const char* ROBOT_TOKEN = "REPLACE_WITH_RANDOM_ALPHANUMERIC_TOKEN";
const int UNO_RX = 25, UNO_TX = 26; // ESP RX from UNO TX; ESP TX to UNO RX, via level shifter
WebServer server(80);
HardwareSerial Uno(2);
unsigned long requestId = 0;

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
  while (Uno.available()) Uno.read();
  unsigned long id = ++requestId;
  char outbound[48];
  if (command) snprintf(outbound,sizeof(outbound),"M,%lu,%c,%d\n",id,command,speed);
  else snprintf(outbound,sizeof(outbound),"Q,%lu\n",id);
  Uno.print(outbound);
  char line[64]; size_t len=0; bool overflow=false;
  unsigned long started=millis();
  while (millis()-started < 220) {
    if (!Uno.available()) {delay(1);continue;}
    char c=Uno.read();
    if(c=='\r') continue;
    if(c=='\n') {
      if(!overflow && len) {
        line[len]='\0';
        unsigned long actual=0; char dir=0, mode=0, phase=0; int pwm=0, cm=0, blocked=0, used=0;
        if(sscanf(line,"S,%lu,%c,%d,%d,%d,%c,%c%n",&actual,&dir,&pwm,&cm,&blocked,&mode,&phase,&used)==7 && used>0 && line[used]=='\0' && actual==id && nameOf(dir) && pwm>=0 && pwm<=65 && ((dir=='S')==(pwm==0)) && (cm==-1 || (cm>=1 && cm<=400)) && (blocked==0 || blocked==1) && (mode=='M' || mode=='A') && phaseOf(phase) && ((mode=='M')==(phase=='I'))) {
          char distance[12]; if(cm<0) strcpy(distance,"null"); else snprintf(distance,sizeof(distance),"%d",cm);
          char json[220]; snprintf(json,sizeof(json),"{\"direction\":\"%s\",\"speed\":%d,\"distance_cm\":%s,\"blocked\":%s,\"mode\":\"%s\",\"phase\":\"%s\"}",nameOf(dir),pwm,distance,blocked?"true":"false",mode=='A'?"auto":"manual",phaseOf(phase));
          server.send(200,"application/json",json); return;
        }
      }
      len=0;overflow=false;
    } else if (!overflow) { if (len < sizeof(line)-1) line[len++]=c; else overflow=true; }
  }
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
  exchange(c,speed);
}
void setup() {
  Serial.begin(115200); Uno.begin(115200,SERIAL_8N1,UNO_RX,UNO_TX);
  if(!tokenConfigured()) {Serial.println("Set a random alphanumeric ROBOT_TOKEN (24+ characters) before use.");return;}
  WiFi.mode(WIFI_STA); WiFi.setAutoReconnect(true); WiFi.begin(WIFI_NAME,WIFI_PASSWORD);
  const char* headers[]={"X-Robot-Token"}; server.collectHeaders(headers,1);
  server.on("/status",HTTP_GET,handleStatus);server.on("/command",HTTP_POST,handleCommand);
  server.begin(); Serial.println("Waiting for Wi-Fi. Motor commands remain idle.");
}
void loop() {
  if(!tokenConfigured()) {delay(500);return;}
  static bool wasConnected=false;
  bool connected=WiFi.status()==WL_CONNECTED;
  if(connected && !wasConnected) {Serial.print("Robot bridge IP: ");Serial.println(WiFi.localIP());}
  if(!connected && wasConnected) {char s[40];snprintf(s,sizeof(s),"M,%lu,S,0\n",++requestId);Uno.print(s);}
  wasConnected=connected;
  if(connected) server.handleClient();
  delay(1);
}
