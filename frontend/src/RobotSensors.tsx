import { useLanguage } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, Droplets, Flame, RefreshCw, Sprout, Thermometer, Wifi, WifiOff } from "lucide-react";
import api from "./api";

type SensorData = { temperature_c:number|null; humidity_percent:number|null; soil_raw:number; soil_percent:number|null; fire:boolean; motion:boolean|null; camera_angle:number; probe_angle:number; probe_stowed:boolean; probe_ready:boolean; travel_allowed:boolean; last_ack:number; pending_id:number };
type Command = {id:number;device:"camera"|"probe";value:number;sentAt:number};
let sequence=0;
function errorText(e:any){return typeof e.response?.data?.detail === "string" ? e.response.data.detail : "Sensor controller could not be reached.";}
export default function RobotSensors({driveActive,robotConnected}:{driveActive:boolean;robotConnected:boolean}){
  const {t}=useLanguage();
  const [data,setData]=useState<SensorData|null>(null);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [angle,setAngle]=useState(90);
  const [busy,setBusy]=useState(false);
  const [waiting,setWaiting]=useState<Command|null>(null);
  const pending=useRef<Command|null>(null);
  const fetching=useRef(false);
  const alive=useRef(true);
  const adjusted=useRef(false);
  const sending=useRef(false);
  async function refresh(){
    if(fetching.current||!alive.current||document.hidden)return;
    fetching.current=true;
    try{
      const {data:status}=await api.get<SensorData>("/robot/sensors",{timeout:2500});
      if(!alive.current)return;
      setData(status);setError("");
      if(!adjusted.current)setAngle(status.camera_angle);
      const cmd=pending.current;
      if(cmd && status.last_ack===cmd.id && (cmd.device==="camera" || (cmd.value===0?status.probe_stowed:status.probe_ready))){
        pending.current=null;setWaiting(null);setNotice(cmd.device==="camera"?"Camera angle command acknowledged.":cmd.value===0?"Stow command settled. Visually verify probe before driving.":"Probe insertion command settled. Inspect the sensor reading.");
        if(cmd.device==="camera")adjusted.current=false;
      }else if(cmd && Date.now()-cmd.sentAt>6000){pending.current=null;setWaiting(null);setNotice("Servo acknowledgment not confirmed. Check the hardware; verify the probe position before driving.");}
    }catch(e){if(alive.current){setData(null);setError(errorText(e));const cmd=pending.current;if(cmd&&Date.now()-cmd.sentAt>6000){pending.current=null;setWaiting(null);setNotice("Servo acknowledgment missing; inspect the hardware.");}}}
    finally{fetching.current=false;}
  }
  useEffect(()=>{alive.current=true;void refresh();const poll=setInterval(()=>void refresh(),2000);return()=>{alive.current=false;clearInterval(poll);};},[]);
  async function servo(device:"camera"|"probe",value:number){
    if(!data||driveActive||!robotConnected||pending.current||sending.current||data.pending_id)return;
    sending.current=true;setBusy(true);setNotice("");
    try{
      sequence=Math.max(Date.now(),sequence+1);
      const {data:result}=await api.post<{command_id:number;status:"pending"}>("/robot/servo",{device,value,sequence},{timeout:3000});
      if(!alive.current)return;
      const cmd={id:result.command_id,device,value,sentAt:Date.now()};pending.current=cmd;setWaiting(cmd);void refresh();
    }catch(e){if(alive.current)setNotice(errorText(e));}
    finally{sending.current=false;if(alive.current)setBusy(false);}
  }
  const locked=!data||!robotConnected||driveActive||busy||!!waiting||!!data?.pending_id;
  return <section className="panel robot-sensors"><div className="robot-title"><div><h3><Sprout size={20}/> {t("Field sensors & servos")}</h3><p>{t("Arduino UNO 2 · Live readings over the DevKit's second UART.")}</p></div><span className={`robot-status ${data?"online":""}`}>{data?<Wifi size={15}/>:<WifiOff size={15}/>} {data?t("Sensor UNO online"):t("Sensor UNO offline")}</span></div>
    <div className="robot-connect"><button className="cam-secondary" onClick={()=>void refresh()}><RefreshCw size={15}/> {t("Refresh sensors")}</button></div>
    {error&&<div className="cam-notice">{t(String(error))}</div>}{data?.fire&&<div className="sensor-alert" role="alert"><Flame size={20}/><div><b>{t("Possible flame detected")}</b><p>{t("Check the area safely. This hobby sensor is not a certified fire alarm.")}</p></div></div>}
    <div className="sensor-readings">
      <div><Thermometer size={19}/><span>{t("Temperature")}</span><strong>{data?.temperature_c!=null?`${data.temperature_c.toFixed(1)} °C`:"—"}</strong></div>
      <div><Droplets size={19}/><span>{t("Humidity")}</span><strong>{data?.humidity_percent!=null?`${data.humidity_percent.toFixed(1)}%`:"—"}</strong></div>
      <div><Sprout size={19}/><span>{t("Soil moisture")}</span><strong>{data?.soil_percent!=null?`${data.soil_percent}%`:data?.probe_ready?t("Uncalibrated"):"—"}</strong><small>{data?`ADC ${data.soil_raw}/1023`:t("No reading")}</small></div>
      <div><Flame size={19}/><span>{t("Flame sensor")}</span><strong className={data?.fire?"robot-warning":""}>{data?(data.fire?t("Detected"):t("Not detected")):"—"}</strong></div>
      <div><AlertTriangle size={19}/><span>{t("Motion (PIR)")}</span><strong>{data?(data.motion===null?t("Warming up"):data.motion?t("Detected"):t("No motion")):"—"}</strong></div>
      <div><Sprout size={19}/><span>{t("Drive interlock")}</span><strong>{data?(data.travel_allowed?t("Probe stowed"):t("Drive inhibited")):"—"}</strong></div>
    </div>
    <div className="sensor-servo-grid"><div className="sensor-servo"><h4><Camera size={18}/> {t("Camera pan")}</h4><p>{t("Commanded angle:")} {data?`${data.camera_angle}°`:"—"}</p><label htmlFor="camera-pan-angle">{t("Pan angle")} <b>{angle}°</b></label><input id="camera-pan-angle" type="range" min={20} max={160} step={5} value={angle} disabled={locked} onChange={e=>{adjusted.current=true;setAngle(Number(e.target.value));}}/><button className="primary full" disabled={locked} onClick={()=>void servo("camera",angle)}>{t("Apply angle")}</button></div><div className="sensor-servo"><h4><Sprout size={18}/> {t("Soil probe")}</h4><p>{data?(data.probe_stowed?t("Stow command settled"):data.probe_ready?t("Sample position settled"):t("Moving / position uncertain")):t("No status")}</p><button className="cam-secondary" disabled={locked} onClick={()=>void servo("probe",1)}>{t("Lower probe")}</button><button className="primary full" disabled={locked} onClick={()=>void servo("probe",0)}>{t("Raise / stow probe")}</button></div></div>
    {waiting&&<div className="cam-notice" role="status">{t("Waiting for Sensor UNO acknowledgment…")}</div>}{notice&&<div className="cam-notice" role="status">{t(notice)}</div>}
    <p className="cam-help">{t("Stop and disarm the robot before moving servos. Angles are commands, not measured positions. Calibrate the soil sensor and probe travel before use; verify stow physically.")}</p>
  </section>;
}
