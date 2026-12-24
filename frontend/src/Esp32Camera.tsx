import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Camera, CheckCircle2, Clock3, Download, Leaf, Play, RefreshCw, ScanLine, Square, Video, WifiOff } from "lucide-react";
import api from "./api";

type Config = { configured: boolean; ip: string | null; stream_url: string | null; message: string };
type Scan = {
  photo: string; captured_at: string; analysis_status: "ok" | "unavailable";
  assessment: "possible_issue" | "no_obvious_issue" | "unclear" | "not_plant";
  possible_disease: string; observations: string; next_steps: string; raw_answer: string;
  model: string | null; message?: string;
};
const labels = {
  possible_issue: "Possible plant health issue",
  no_obvious_issue: "No obvious visible symptoms",
  unclear: "Uncertain — more inspection needed",
  not_plant: "No plant identified in frame",
};
function errorMessage(e: any) {
  if (e.response?.status === 401) return "Your login session is no longer valid. Sign out and sign in again.";
  return typeof e.response?.data?.detail === "string" ? e.response.data.detail : "Camera server request failed. Check the backend and Wi-Fi connection.";
}
function timestamp(value: string) { return new Date(value).toLocaleString(); }

export default function Esp32Camera() {
  const [config, setConfig] = useState<Config | null>(null);
  const [loading, setLoading] = useState(true);
  const [stream, setStream] = useState(false);
  const [streamStatus, setStreamStatus] = useState<"idle"|"connecting"|"live"|"error">("idle");
  const [streamKey, setStreamKey] = useState(0);
  const [crop, setCrop] = useState("");
  const [language, setLanguage] = useState("Marathi");
  const [interval, setIntervalSeconds] = useState(60);
  const [auto, setAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [records, setRecords] = useState<Scan[]>([]);
  const [selected, setSelected] = useState(0);
  const scanRequest = useRef<AbortController | null>(null);
  const configRequest = useRef<AbortController | null>(null);
  const active = useRef(true);

  const loadConfig = useCallback(async () => {
    configRequest.current?.abort();
    const request = new AbortController();
    configRequest.current = request;
    setLoading(true); setError(""); setStream(false); setStreamStatus("idle"); setAuto(false);
    try {
      const {data} = await api.get<Config>("/esp32/config", {signal:request.signal, timeout:15000});
      if (!request.signal.aborted) setConfig(data);
    } catch(e:any) {
      if (!request.signal.aborted) {setConfig(null); setError(errorMessage(e));}
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, []);
  useEffect(()=>{
    active.current = true;
    void loadConfig();
    return () => {active.current = false; configRequest.current?.abort(); scanRequest.current?.abort(); scanRequest.current=null;};
  },[loadConfig]);

  const scan = useCallback(async (): Promise<boolean> => {
    if (scanRequest.current || !config?.configured) return false;
    const request = new AbortController();
    scanRequest.current = request;
    setBusy(true); setError("");
    try {
      const {data} = await api.post<Scan>("/esp32/scan", {crop, language}, {signal:request.signal, timeout:100000});
      if (!active.current || request.signal.aborted) return false;
      setRecords(old=>[data,...old].slice(0,6));
      setSelected(0);
      if (data.analysis_status !== "ok") {
        setAuto(false);
        return false;
      }
      return true;
    } catch(e:any) {
      if (active.current && !request.signal.aborted) {setError(errorMessage(e));setAuto(false);}
      return false;
    } finally {
      if (scanRequest.current === request) scanRequest.current = null;
      if (active.current && !request.signal.aborted) setBusy(false);
    }
  },[config?.configured,crop,language]);

  useEffect(()=>{
    if (!auto) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (stopped) return;
      const ok = await scan();
      if (!stopped && ok) timer = setTimeout(run, interval * 1000);
    };
    void run();
    return ()=>{stopped=true; if(timer)clearTimeout(timer);};
  },[auto,interval,scan]);

  const result=records[selected];
  const startStream=()=>{setStreamKey(k=>k+1);setStreamStatus("connecting");setStream(true);};
  const stopStream=()=>{setStream(false);setStreamStatus("idle");};
  return <div className="cam-workspace">
    <section className="panel cam-live">
      <div className="cam-panel-heading"><div><h3><Video size={20}/> Live ESP32-CAM</h3><p>{config?.configured ? "Camera IP: "+config.ip : "Local Wi-Fi camera"}</p></div><button className="cam-secondary" disabled={loading||busy||auto} onClick={()=>void loadConfig()}><RefreshCw size={15}/> Refresh</button></div>
      <div className="cam-view">
        {stream && config?.stream_url && streamStatus!=="error" ? <img key={streamKey} src={config.stream_url+"?t="+streamKey} alt="Live ESP32-CAM plant view" onLoad={()=>setStreamStatus("live")} onError={()=>setStreamStatus("error")}/> :
        <div className="cam-placeholder">{streamStatus==="error"?<WifiOff size={42}/>:<Video size={44}/>}<strong>{streamStatus==="error"?"Live stream unavailable":"Live camera preview"}</strong><span>{streamStatus==="error"?"Check the Wi-Fi, camera power and IP.":config?.configured?"Press Start live view to connect.":"Configure ESP32_CAM_IP in the backend .env file."}</span></div>}
        <div className="cam-live-badge"><i className={streamStatus==="live"?"on":""}/>{streamStatus==="live"?"Live":streamStatus==="connecting"?"Connecting":streamStatus==="error"?"Offline":"Paused"}</div>
      </div>
      <div className="cam-controls">
        <button className="primary" disabled={!config?.configured||loading} onClick={stream&&streamStatus!=="error"?stopStream:startStream}>{stream&&streamStatus!=="error"?<><Square size={16}/> Pause live view</>:<><Play size={16}/> Start live view</>}</button>
        {config?.stream_url&&<a className="cam-secondary" href={"http://"+config.ip} target="_blank" rel="noreferrer">Open camera page</a>}
      </div>
      {config && !config.configured && <div className="cam-notice"><AlertCircle size={18}/><span>{config.message}</span></div>}
      {error&&<div className="cam-notice" role="alert"><AlertCircle size={18}/><span>{error}</span></div>}
      <p className="cam-help">Keep the camera and laptop on the same trusted 2.4 GHz Wi-Fi. If capturing while streaming fails, pause the stream and retry.</p>
    </section>
    <section className="panel cam-scan-panel">
      <div className="cam-panel-heading"><div><h3><ScanLine size={20}/> Plant disease monitoring</h3><p>One photo per scan, analysed with Gemini Vision.</p></div><span className={"cam-tag "+(auto?"active":"")}>{auto?"Auto scan on":"Manual mode"}</span></div>
      <div className="cam-field-grid">
        <label>Crop (optional)<input value={crop} onChange={e=>setCrop(e.target.value)} maxLength={100} placeholder="e.g. Tomato" disabled={busy||auto}/></label>
        <label>Result language<select value={language} onChange={e=>setLanguage(e.target.value)} disabled={busy||auto}><option>Marathi</option><option>Hindi</option><option>English</option></select></label>
      </div>
      <button className="primary full" disabled={!config?.configured||busy||auto||loading} onClick={()=>void scan()}><Camera size={17}/> {busy?"Capturing & analysing…":"Capture & analyse now"}</button>
      <div className="cam-auto">
        <div><h4><Clock3 size={17}/> Automatic analysis</h4><p>Start auto-scan to capture and analyse a new photo repeatedly.</p></div>
        <label>Wait after each scan<select value={interval} disabled={auto||busy} onChange={e=>setIntervalSeconds(Number(e.target.value))}><option value={30}>30 seconds</option><option value={60}>1 minute</option><option value={120}>2 minutes</option><option value={300}>5 minutes</option></select></label>
        <button className={auto?"cam-stop":"primary full"} disabled={!config?.configured||loading||(!auto&&busy)} onClick={()=>setAuto(!auto)}>{auto?<><Square size={16}/> Stop auto scan</>:<><Play size={16}/> Start auto scan</>}</button>
        <small>{busy?"A scan is in progress.":auto?"Next scan runs after the selected interval.":"Automatic scanning is off."}</small>
      </div>
      <p className="cam-help">Each scan sends a still image to Gemini and may use API quota. Automatic scans stop when you leave this page, on errors, or when you press Stop. An already-started request may finish.</p>
    </section>
    <section className="panel cam-results">
      <div className="cam-panel-heading"><div><h3><Leaf size={20}/> Latest plant assessment</h3><p>{result?timestamp(result.captured_at):"Captured photo and AI observations appear here."}</p></div>{result&&<a className="cam-secondary" download={"plant-"+result.captured_at.replace(/[:.]/g,"-")+".jpg"} href={result.photo}><Download size={15}/> Save photo</a>}</div>
      {!result?<div className="cam-empty">{busy?<><span className="spinner cam-spinner"/> Capturing photo and analysing plant health…</>:<><Camera size={34}/><b>No scan yet</b><span>Start a manual or automatic scan.</span></>}</div>:
      <div className="cam-assessment">
        <img className="cam-snapshot" src={result.photo} alt="Captured plant image"/>
        <div className="cam-details">
          {result.analysis_status==="unavailable"?<div className="cam-notice"><AlertCircle size={17}/><span>{result.message}</span></div>:<>
            <div className={"cam-result-tag "+result.assessment}>{result.assessment==="no_obvious_issue"?<CheckCircle2 size={16}/>:<AlertCircle size={16}/>} {labels[result.assessment]}</div>
            {result.possible_disease&&<><span className="cam-result-label">Possible disease or cause</span><h4>{result.possible_disease}</h4></>}
            {result.observations&&<><span className="cam-result-label">Visible observations</span><p>{result.observations}</p></>}
            {result.next_steps&&<><span className="cam-result-label">Suggested next checks</span><p>{result.next_steps}</p></>}
            {result.raw_answer&&<><span className="cam-result-label">Unstructured AI response</span><p>{result.raw_answer}</p></>}
            <small>Gemini · {result.model || "Model not reported"}</small>
          </>}
          <p className="cam-disclaimer">Photo-based assessment is tentative, not a verified diagnosis. Confirm with an agricultural specialist before treatment.</p>
        </div>
      </div>}
      {records.length>1&&<div className="cam-history"><h4>Recent scans <span>Current page only</span></h4><div>{records.map((item,i)=><button className={selected===i?"selected":""} key={item.captured_at} onClick={()=>setSelected(i)}><img src={item.photo} alt={"Plant scan "+(i+1)}/><span>{new Date(item.captured_at).toLocaleTimeString()}</span></button>)}</div></div>}
    </section>
  </div>;
}
