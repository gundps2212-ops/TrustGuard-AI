import { useLanguage } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bot, Gauge, Hand, Radio, ShieldAlert, Square, Wifi, WifiOff } from "lucide-react";
import api from "./api";
import Esp32Camera from "./Esp32Camera";
import RobotSensors from "./RobotSensors";

type Direction = "forward" | "backward" | "left" | "right" | "stop";
type Motion = Exclude<Direction, "stop">;
type Mode = "manual" | "auto";
type Run = Motion | "auto";
type Command = Direction | "auto_start" | "auto_keepalive";
type Config = { configured: boolean; ip?: string; message: string; max_speed?: number };
type Telemetry = { direction: Direction; speed: number; distance_cm: number | null; blocked: boolean; mode: Mode; phase: string };
let lastSequence = 0;
function command(direction: Command, speed: number) { lastSequence = Math.max(Date.now(), lastSequence + 1); return {direction, speed, sequence:lastSequence}; }
const keys: Record<string, Motion> = { ArrowUp: "forward", ArrowDown: "backward", ArrowLeft: "left", ArrowRight: "right", w: "forward", s: "backward", a: "left", d: "right" };
const buttons = [ { direction: "forward", label: "Forward", icon: ArrowUp }, { direction: "left", label: "Left", icon: ArrowLeft }, { direction: "right", label: "Right", icon: ArrowRight }, { direction: "backward", label: "Reverse", icon: ArrowDown } ] as const;
function message(e: any) { return e.response?.status === 401 ? "Session expired. Sign in again; the Arduino stops when commands cease." : typeof e.response?.data?.detail === "string" ? e.response.data.detail : "Robot connection failed. Automatic motor timeout should stop the robot; verify physically."; }

export default function RobotControl() {
  const {t}=useLanguage();
  const [config, setConfig] = useState<Config | null>(null);
  const [connected, setConnected] = useState(false);
  const [armed, setArmed] = useState(false);
  const [speed, setSpeed] = useState(35);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [holding, setHolding] = useState<Run | null>(null);
  const [mode, setMode] = useState<Mode>("manual");
  const modeRef = useRef<Mode>("manual");
  const [stopping, setStopping] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const enabled = useRef(false);
  const online = useRef(false);
  const held = useRef<Run | null>(null);
  const requestedSpeed = useRef(35);
  const pending = useRef<Promise<void> | null>(null);
  const stopPending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actions = useRef<{ begin: (d: Motion) => void; halt: (disarm?: boolean) => void }>({ begin: () => {}, halt: () => {} });

  function disarm() { enabled.current = false; if (alive.current) setArmed(false); }
  function disconnect(e: any) {
    online.current = false; disarm(); held.current = null;
    if (timer.current) clearTimeout(timer.current);
    if (alive.current) { setConnected(false); setHolding(null); setTelemetry(null); setError(message(e)); }
  }
  function update(value: Telemetry) { if (alive.current) setTelemetry(value); }
  function track(work: Promise<void>) {
    pending.current = work;
    void work.finally(() => { if (pending.current === work) pending.current = null; });
    return work;
  }
  function halt(lockControls = false) {
    const wasMoving = held.current !== null;
    held.current = null;
    if (timer.current) clearTimeout(timer.current);
    if (alive.current) setHolding(null);
    if (lockControls) disarm();
    if (stopPending.current || (!wasMoving && !lockControls)) return;
    stopPending.current = true;
    if (alive.current) setStopping(true);
    const current = pending.current;
    void (async () => {
      try {
        await current;
        const {data} = await api.post<Telemetry>("/robot/command", command("stop", 0), {timeout: 4000});
        update(data);
        if (data.direction !== "stop" || data.mode !== "manual") throw new Error("Stop was not confirmed");
      } catch(e) { disconnect(e); }
      finally { stopPending.current = false; if (alive.current) setStopping(false); }
    })();
  }
  function pulse(direction: Run, first = false) {
    if (!alive.current || !enabled.current || held.current !== direction || stopPending.current) return;
    const work = (async () => {
      try {
        const auto = direction === "auto";
        const action: Command = auto ? (first ? "auto_start" : "auto_keepalive") : direction;
        const {data} = await api.post<Telemetry>("/robot/command", command(action, auto ? Math.min(requestedSpeed.current, 40) : requestedSpeed.current), {timeout: 3500});
        update(data);
        if (held.current !== direction || !enabled.current || !alive.current) return;
        if (auto ? data.mode !== "auto" : (data.mode !== "manual" || data.direction !== direction)) {
          // Do not retry an expired Auto session or refused manual command.
          halt(true);
          setError(auto ? "Automatic mode stopped or timed out. Select Start automatic again only when safe." : "Movement was refused by the Arduino. Check the sensor and surroundings, then enable again.");
          return;
        }
        timer.current = setTimeout(() => pulse(direction), 100);
      } catch(e) { disconnect(e); }
    })();
    track(work);
  }
  function begin(direction: Motion) {
    if (!alive.current || modeRef.current !== "manual" || !enabled.current || !online.current || held.current || pending.current || stopPending.current || document.hidden) return;
    setError(""); held.current = direction; setHolding(direction); pulse(direction);
  }
  actions.current = { begin, halt };
  function chooseMode(next: Mode) {
    if (modeRef.current === next) return;
    if (enabled.current || held.current) halt(true);
    modeRef.current = next; setMode(next); setError("");
    if (next === "auto" && requestedSpeed.current > 40) { requestedSpeed.current = 40; setSpeed(40); }
  }
  function startAutomatic() {
    if (modeRef.current !== "auto" || !online.current || enabled.current || pending.current || stopPending.current || document.hidden || telemetry?.direction !== "stop" || telemetry?.mode !== "manual") return;
    setError(""); enabled.current=true; setArmed(true); held.current="auto"; setHolding("auto");
    pulse("auto", true);
  }

  async function connect() {
    if (pending.current || stopPending.current) return;
    disarm(); setConnecting(true); setError("");
    await track((async () => {
      try {
        const {data: cfg} = await api.get<Config>("/robot/config", {timeout: 4000});
        if (!alive.current) return;
        setConfig(cfg);
        if (!cfg.configured) {online.current = false; setConnected(false); setTelemetry(null); return;}
        // Connect with a stop handshake, not a movement command.
        const {data} = await api.post<Telemetry>("/robot/command", command("stop", 0), {timeout: 4000});
        if (!alive.current) return;
        if (data.direction !== "stop" || data.mode !== "manual") throw new Error("Stop not confirmed");
        online.current = true; setConnected(true); update(data);
      } catch(e) {disconnect(e);}
      finally { if (alive.current) setConnecting(false); }
    })());
    if (alive.current) setConnecting(false);
  }
  useEffect(() => {
    alive.current = true;
    const lostFocus = () => { if (enabled.current || held.current) actions.current.halt(true); };
    const visibility = () => { if (document.hidden) lostFocus(); };
    const keydown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && enabled.current) { e.preventDefault(); actions.current.halt(true); return; }
      if (!enabled.current || e.repeat || e.ctrlKey || e.altKey || e.metaKey || (e.target instanceof HTMLElement && (e.target.matches("input,select,textarea,button") || e.target.isContentEditable))) return;
      const direction = keys[e.key] || keys[e.key.toLowerCase()];
      if (direction) { e.preventDefault(); actions.current.begin(direction); }
    };
    const keyup = (e: KeyboardEvent) => { if ((keys[e.key] || keys[e.key.toLowerCase()]) === held.current) { e.preventDefault(); actions.current.halt(); } };
    window.addEventListener("blur", lostFocus); window.addEventListener("pagehide", lostFocus);
    window.addEventListener("keydown", keydown); window.addEventListener("keyup", keyup); document.addEventListener("visibilitychange", visibility);
    const poll = setInterval(() => {
      if (!online.current || held.current || pending.current || stopPending.current || document.hidden) return;
      track((async () => {try { const {data} = await api.get<Telemetry>("/robot/status", {timeout: 3500}); update(data); if (data.direction !== "stop" || data.mode !== "manual") actions.current.halt(true); } catch(e) { disconnect(e); }})());
    }, 3000);
    return () => { alive.current = false; clearInterval(poll); lostFocus(); if (timer.current) clearTimeout(timer.current); window.removeEventListener("blur", lostFocus); window.removeEventListener("pagehide", lostFocus); window.removeEventListener("keydown", keydown); window.removeEventListener("keyup", keyup); document.removeEventListener("visibilitychange", visibility); };
  }, []);

  function enable() {
    if (modeRef.current !== "manual" || !online.current || pending.current || stopPending.current || telemetry?.direction !== "stop" || telemetry?.mode !== "manual") return;
    enabled.current = true; setArmed(true); setError("");
    // Move focus off the enable button so keyboard steering works immediately.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  return <div className={"robot-workspace"+(armed||holding||stopping?" robot-drive-active":"")}>
    <div className="robot-camera robot-camera-top"><Esp32Camera/></div>
    <section className="panel robot-drive">
      <div className="robot-title"><div><h3><Bot size={20}/> {t("Robot drive")}</h3><p>{t("Choose Manual or Automatic. Motion only starts when you explicitly enable it.")}</p></div><span className={`robot-status ${connected ? "online" : ""}`}>{connected ? <Wifi size={15}/> : <WifiOff size={15}/>} {connected ? t("Connected") : t("Not connected")}</span></div>
      <div className="robot-connect"><button className="cam-secondary" disabled={connecting || armed || stopping} onClick={()=>void connect()}>{connecting ? t("Connecting…") : connected ? t("Reconnect") : t("Connect robot")}</button><span>{config?.configured ? `DevKit · ${config.ip}` : "Arduino UNO + ESP32 DevKit"}</span></div>
      {config && !config.configured && <div className="cam-notice">{t(config.message)}</div>}
      {error && <div className="ag-error" role="alert">{t(String(error))}</div>}
      <div className="robot-mode-tabs" role="group" aria-label={t("Drive mode")}><button type="button" aria-pressed={mode==="manual"} className={mode==="manual"?"selected":""} disabled={stopping||connecting} onClick={()=>chooseMode("manual")}>{t("Manual")}</button><button type="button" aria-pressed={mode==="auto"} className={mode==="auto"?"selected":""} disabled={stopping||connecting} onClick={()=>chooseMode("auto")}>{t("Automatic")}</button></div>
      <div className="robot-speed"><label htmlFor="robot-speed"><Gauge size={17}/> {t("Speed limit")} <strong>{speed}%</strong></label><input id="robot-speed" type="range" min={20} max={mode==="auto"?40:65} step={5} value={speed} disabled={!!holding || stopping} onChange={e=>{requestedSpeed.current=Number(e.target.value);setSpeed(requestedSpeed.current);}}/><div><span>20%</span><span>{mode==="auto"?40:65}%</span></div></div>
      {mode==="manual" ? <><div className="robot-pad" aria-label={t("Robot direction controls")}>{buttons.map(({direction,label,icon:Icon})=><button key={direction} type="button" aria-label={t(label)} className={`robot-dir ${direction} ${holding===direction?"pressed":""}`} disabled={!armed||!connected||stopping||(direction==="forward"&&!!telemetry?.blocked)} onPointerDown={e=>{if(e.button!==0)return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); begin(direction);}} onPointerUp={()=>halt()} onPointerCancel={()=>halt(true)} onLostPointerCapture={()=>halt()} onKeyDown={e=>{if((e.key===" "||e.key==="Enter")&&!e.repeat){e.preventDefault();begin(direction);}}} onKeyUp={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();halt();}}}><Icon size={25}/><span>{t(label)}</span></button>)}<button className="robot-center-stop" aria-label={t("Stop and disable controls")} onClick={()=>halt(true)}><Square size={19} fill="currentColor"/> {t("STOP")}</button></div>
      <div className="robot-arm-row">{armed ? <button className="cam-secondary" onClick={()=>halt(true)}><Hand size={16}/> {t("Disable drive")}</button> : <button className="primary" disabled={!connected||connecting||stopping||telemetry?.direction!=="stop"||telemetry?.mode!=="manual"} onClick={enable}><Radio size={17}/> {t("Enable drive")}</button>}<span>{stopping?t("Stopping…"):armed?t("Drive enabled"):t("Drive disabled")}</span></div></>:<div className="robot-auto-box"><h4><Bot size={17}/> {t("Automatic obstacle avoidance")}</h4><p>{t("The robot drives slowly, stops at an obstacle, briefly reverses, checks left and right with the servo, then turns only toward a measured clear side.")}</p><p>{t("Stay in sight. Leaving this page or losing the connection stops Auto. Rear and side collision detection are not provided.")}</p>{holding==="auto" ? <button className="cam-stop" onClick={()=>halt(true)}><Square size={16}/> {t("Stop automatic")}</button>:<button className="primary full" disabled={!connected||connecting||stopping||armed||telemetry?.direction!=="stop"||telemetry?.mode!=="manual"} onClick={startAutomatic}><Radio size={17}/> {t("Start automatic")}</button>}</div>}
      <button className="robot-emergency" disabled={!connected&&!holding&&!armed} onClick={()=>halt(true)}><ShieldAlert size={19}/> {t("Emergency stop / disable")}</button>
      <p className="cam-help">{t("Manual keyboard: W A S D or arrows. Esc stops either mode. Use only within sight of the robot. The Arduino times out movement when commands cease; a physical motor-power switch remains essential.")}</p>
    </section>
    <section className="panel robot-telemetry"><div className="robot-title"><div><h3><Radio size={20}/> {t("Robot telemetry")}</h3><p>{t("Readings acknowledged by the Arduino.")}</p></div></div><div className="robot-readings"><div><span>{t("Active mode")}</span><strong>{connected&&telemetry?t(telemetry.mode):"—"}</strong></div><div><span>{t("Auto activity")}</span><strong>{connected&&telemetry?t(telemetry.phase.replace(/_/g," ")):"—"}</strong></div><div><span>{t("Movement")}</span><strong>{connected&&telemetry?t(telemetry.direction):"—"}</strong></div><div><span>{t("Applied PWM")}</span><strong>{connected&&telemetry?`${telemetry.speed}%`:"—"}</strong></div><div><span>{t("Front distance")}</span><strong>{connected&&telemetry?.distance_cm!=null?`${telemetry.distance_cm} cm`:"—"}</strong></div><div><span>{t("Forward guard")}</span><strong className={connected&&telemetry?.blocked?"robot-warning":""}>{connected&&telemetry?(telemetry.blocked?t("Blocked / no echo"):t("Clear")):"—"}</strong></div></div><div className="cam-notice"><ShieldAlert size={17}/> {t("Front sensor is only an aid, not a safety system. Reverse and turns have no obstacle coverage. Keep people clear of the robot.")}</div><p className="cam-help">{t("Camera and AI analysis above use the separate ESP32-CAM. They do not issue motor commands.")}</p></section>
    <div className="robot-camera"><RobotSensors robotConnected={connected} driveActive={armed||!!holding||stopping||connecting}/></div>
    {(armed||holding||stopping)&&<button type="button" className="robot-floating-stop" onClick={()=>halt(true)} disabled={stopping}><ShieldAlert size={19}/> {t(stopping?"Stopping…":"Emergency stop / disable")}</button>}
  </div>;
}
