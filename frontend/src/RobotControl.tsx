import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bot, Gauge, Hand, Radio, ShieldAlert, Square, Wifi, WifiOff } from "lucide-react";
import api from "./api";
import Esp32Camera from "./Esp32Camera";

type Direction = "forward" | "backward" | "left" | "right" | "stop";
type Motion = Exclude<Direction, "stop">;
type Config = { configured: boolean; ip?: string; message: string; max_speed?: number };
type Telemetry = { direction: Direction; speed: number; distance_cm: number | null; blocked: boolean };
let lastSequence = 0;
function command(direction: Direction, speed: number) { lastSequence = Math.max(Date.now(), lastSequence + 1); return {direction, speed, sequence:lastSequence}; }
const keys: Record<string, Motion> = { ArrowUp: "forward", ArrowDown: "backward", ArrowLeft: "left", ArrowRight: "right", w: "forward", s: "backward", a: "left", d: "right" };
const buttons = [ { direction: "forward", label: "Forward", icon: ArrowUp }, { direction: "left", label: "Left", icon: ArrowLeft }, { direction: "right", label: "Right", icon: ArrowRight }, { direction: "backward", label: "Reverse", icon: ArrowDown } ] as const;
function message(e: any) { return e.response?.status === 401 ? "Session expired. Sign in again; the Arduino stops when commands cease." : typeof e.response?.data?.detail === "string" ? e.response.data.detail : "Robot connection failed. Automatic motor timeout should stop the robot; verify physically."; }

export default function RobotControl() {
  const [config, setConfig] = useState<Config | null>(null);
  const [connected, setConnected] = useState(false);
  const [armed, setArmed] = useState(false);
  const [speed, setSpeed] = useState(35);
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null);
  const [holding, setHolding] = useState<Motion | null>(null);
  const [stopping, setStopping] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const enabled = useRef(false);
  const online = useRef(false);
  const held = useRef<Motion | null>(null);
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
        if (data.direction !== "stop") throw new Error("Stop was not confirmed");
      } catch(e) { disconnect(e); }
      finally { stopPending.current = false; if (alive.current) setStopping(false); }
    })();
  }
  function pulse(direction: Motion) {
    if (!alive.current || !enabled.current || held.current !== direction || stopPending.current) return;
    const work = (async () => {
      try {
        const {data} = await api.post<Telemetry>("/robot/command", command(direction, requestedSpeed.current), {timeout: 3500});
        update(data);
        if (held.current !== direction || !enabled.current || !alive.current) return;
        if (data.direction !== direction) {
          // A sensor refusal or a direction change is never automatically retried.
          held.current = null; disarm();
          setHolding(null); setError("Movement was refused by the Arduino. Check the obstacle sensor and surroundings, then enable again.");
          return;
        }
        timer.current = setTimeout(() => pulse(direction), 100);
      } catch(e) { disconnect(e); }
    })();
    track(work);
  }
  function begin(direction: Motion) {
    if (!alive.current || !enabled.current || !online.current || held.current || pending.current || stopPending.current || document.hidden) return;
    setError(""); held.current = direction; setHolding(direction); pulse(direction);
  }
  actions.current = { begin, halt };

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
        if (data.direction !== "stop") throw new Error("Stop not confirmed");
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
      track((async () => {try { const {data} = await api.get<Telemetry>("/robot/status", {timeout: 3500}); update(data); if (data.direction !== "stop") actions.current.halt(true); } catch(e) { disconnect(e); }})());
    }, 3000);
    return () => { alive.current = false; clearInterval(poll); lostFocus(); if (timer.current) clearTimeout(timer.current); window.removeEventListener("blur", lostFocus); window.removeEventListener("pagehide", lostFocus); window.removeEventListener("keydown", keydown); window.removeEventListener("keyup", keyup); document.removeEventListener("visibilitychange", visibility); };
  }, []);

  function enable() {
    if (!online.current || pending.current || stopPending.current || telemetry?.direction !== "stop") return;
    enabled.current = true; setArmed(true); setError("");
    // Move focus off the enable button so keyboard steering works immediately.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }
  return <div className="robot-workspace">
    <section className="panel robot-drive">
      <div className="robot-title"><div><h3><Bot size={20}/> Manual drive</h3><p>Hold a direction to drive; release to stop.</p></div><span className={`robot-status ${connected ? "online" : ""}`}>{connected ? <Wifi size={15}/> : <WifiOff size={15}/>} {connected ? "Connected" : "Not connected"}</span></div>
      <div className="robot-connect"><button className="cam-secondary" disabled={connecting || armed || stopping} onClick={()=>void connect()}>{connecting ? "Connecting…" : connected ? "Reconnect" : "Connect robot"}</button><span>{config?.configured ? `DevKit · ${config.ip}` : "Arduino UNO + ESP32 DevKit"}</span></div>
      {config && !config.configured && <div className="cam-notice">{config.message}</div>}
      {error && <div className="ag-error" role="alert">{error}</div>}
      <div className="robot-speed"><label htmlFor="robot-speed"><Gauge size={17}/> Speed limit <strong>{speed}%</strong></label><input id="robot-speed" type="range" min={20} max={65} step={5} value={speed} disabled={!!holding || stopping} onChange={e=>{requestedSpeed.current=Number(e.target.value);setSpeed(requestedSpeed.current);}}/><div><span>20%</span><span>65%</span></div></div>
      <div className="robot-pad" aria-label="Robot direction controls">{buttons.map(({direction,label,icon:Icon})=><button key={direction} type="button" aria-label={label} className={`robot-dir ${direction} ${holding===direction?"pressed":""}`} disabled={!armed||!connected||stopping||(direction==="forward"&&!!telemetry?.blocked)} onPointerDown={e=>{if(e.button!==0)return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); begin(direction);}} onPointerUp={()=>halt()} onPointerCancel={()=>halt(true)} onLostPointerCapture={()=>halt()} onKeyDown={e=>{if((e.key===" "||e.key==="Enter")&&!e.repeat){e.preventDefault();begin(direction);}}} onKeyUp={e=>{if(e.key===" "||e.key==="Enter"){e.preventDefault();halt();}}}><Icon size={25}/><span>{label}</span></button>)}<button className="robot-center-stop" aria-label="Stop and disable controls" onClick={()=>halt(true)}><Square size={19} fill="currentColor"/> STOP</button></div>
      <div className="robot-arm-row">{armed ? <button className="cam-secondary" onClick={()=>halt(true)}><Hand size={16}/> Disable drive</button> : <button className="primary" disabled={!connected||connecting||stopping||telemetry?.direction!=="stop"} onClick={enable}><Radio size={17}/> Enable drive</button>}<span>{stopping?"Stopping…":armed?"Drive enabled":"Drive disabled"}</span></div>
      <button className="robot-emergency" disabled={!connected&&!holding&&!armed} onClick={()=>halt(true)}><ShieldAlert size={19}/> Emergency stop / disable</button>
      <p className="cam-help">Keyboard: W A S D or arrow keys; Esc disables drive. Use only within sight of the robot. The Arduino times out movement when commands cease; a physical motor-power switch remains essential.</p>
    </section>
    <section className="panel robot-telemetry"><div className="robot-title"><div><h3><Radio size={20}/> Robot telemetry</h3><p>Readings acknowledged by the Arduino.</p></div></div><div className="robot-readings"><div><span>Movement</span><strong>{connected&&telemetry?telemetry.direction:"—"}</strong></div><div><span>Applied PWM</span><strong>{connected&&telemetry?`${telemetry.speed}%`:"—"}</strong></div><div><span>Front distance</span><strong>{connected&&telemetry?.distance_cm!=null?`${telemetry.distance_cm} cm`:"—"}</strong></div><div><span>Forward guard</span><strong className={connected&&telemetry?.blocked?"robot-warning":""}>{connected&&telemetry?(telemetry.blocked?"Blocked / no echo":"Clear"):"—"}</strong></div></div><div className="cam-notice"><ShieldAlert size={17}/> Front sensor is only an aid, not a safety system. Reverse and turns have no obstacle coverage. Keep people clear of the robot.</div><p className="cam-help">Camera and AI analysis below use the separate ESP32-CAM. They do not issue motor commands.</p></section>
    <div className="robot-camera"><Esp32Camera/></div>
  </div>;
}
