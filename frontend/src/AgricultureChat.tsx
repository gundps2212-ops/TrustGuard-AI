import { useLanguage, languageName } from "./i18n";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, CloudSun, Database, ImagePlus, Leaf, MapPin, Send, ShieldCheck, Sprout, Trash2, TrendingUp, X } from "lucide-react";
import api from "./api";

type SourceKind = "weather" | "climate" | "market";
type Source = { kind: SourceKind; name: string; url: string; status: "ok" | "empty" | "unavailable" | "needs_input"; detail: string; rows: Record<string, string | number | null>[] };
type Reply = { answer: string; provider: string | null; model: string | null; status: "ok" | "unavailable"; sources: Source[]; attempts: string[] };
type Turn = { question: string; photoName?: string; reply?: Reply; error?: string };
const sourceOptions = [
  { id: "weather" as const, name: "Weather & soil moisture", icon: CloudSun, description: "5-day forecast · Open-Meteo" },
  { id: "climate" as const, name: "Historical climate", icon: Sprout, description: "Rain & solar data · NASA POWER" },
  { id: "market" as const, name: "Mandi market prices", icon: TrendingUp, description: "Government reports · AGMARKNET" }
];
const examples = [
  { icon: Leaf, title: "Crop health", question: "How do I identify nutrient deficiency and common diseases in my tomato crop?", sources: [] },
  { icon: CloudSun, title: "Weather & irrigation", question: "Based on the weather forecast and soil moisture, what should I consider before irrigating?", sources: ["weather"] as SourceKind[] },
  { icon: TrendingUp, title: "Market prices", question: "Show the available mandi prices for my crop, including the dates and markets.", sources: ["market"] as SourceKind[] },
  { icon: Sprout, title: "Climate conditions", question: "Explain the recent rainfall and temperature conditions for my farm location.", sources: ["climate"] as SourceKind[] }
];

function getSavedTurns(key: string): Turn[] {
  try { const t = JSON.parse(sessionStorage.getItem(key) || "[]"); return Array.isArray(t) ? t.slice(-15) : []; }
  catch { return []; }
}

function SourceCard({ source }: { source: Source }) {
  const {t}=useLanguage();
  return <details className="ag-source-card" open={source.status !== "ok" || undefined}>
    <summary><span><Database size={15}/> {source.name}</span><span className={`ag-source-status ${source.status}`}>{source.status === "ok" ? t("Data retrieved") : source.status === "empty" ? t("No records") : source.status === "needs_input" ? t("Needs details") : t("Unavailable")}</span></summary>
    <p>{source.detail}</p>
    {!!source.rows.length && <div className="ag-table-scroll"><table><thead><tr>{Object.keys(source.rows[0]).map(k=><th key={k}>{k}</th>)}</tr></thead><tbody>{source.rows.map((r,i)=><tr key={i}>{Object.keys(source.rows[0]).map(k=><td key={k}>{r[k] ?? "—"}</td>)}</tr>)}</tbody></table></div>}
    <a href={source.url} target="_blank" rel="noreferrer">{t("About this data source")} <ArrowRight size={13}/></a>
  </details>;
}

export default function AgricultureChat({ userId, onVerify }: { userId: string; onVerify: (question: string, answer: string) => void }) {
  const {t,apiLanguage}=useLanguage();
  const storageKey = "tg_agri_chat_" + userId;
  const [turns, setTurns] = useState<Turn[]>(()=>getSavedTurns(storageKey));
  const [question, setQuestion] = useState("");
  const [provider, setProvider] = useState("Auto");
  const [language, setLanguage] = useState(apiLanguage as string);
  useEffect(()=>setLanguage(apiLanguage),[apiLanguage]);
  const [location, setLocation] = useState("");
  const [state, setState] = useState("Maharashtra");
  const [district, setDistrict] = useState("");
  const [commodity, setCommodity] = useState("");
  const [sources, setSources] = useState<SourceKind[]>([]);
  const [attachment, setAttachment] = useState<{ name: string; data: string } | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bottom = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(()=>{ try { sessionStorage.setItem(storageKey, JSON.stringify(turns.slice(-15))); } catch {/* session storage may be restricted */} },[turns,storageKey]);
  useEffect(()=>{ if (turns.length) bottom.current?.scrollIntoView({block:"nearest", behavior:"auto"}); },[turns.length,busy]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = question.trim();
    if (!text || busy || reading) return;
    if ((sources.includes("weather") || sources.includes("climate")) && !location.trim()) { setError("Enter your farm city or town to request forecast or climate data."); return; }
    if (sources.includes("market") && (!state.trim() || !commodity.trim())) { setError("Enter the state and commodity in English for mandi data."); return; }
    setError(""); setBusy(true);
    const history = turns.filter(t=>t.reply?.status==="ok").slice(-4).flatMap(t=>[{role:"user",content:t.question.slice(0,5000)}, {role:"assistant",content:t.reply!.answer.slice(0,5000)}]);
    const turn: Turn = {question:text,photoName:attachment?.name};
    setTurns(t=>[...t,turn]); setQuestion(""); setAttachment(null);
    if(fileRef.current) fileRef.current.value="";
    try {
      const {data} = await api.post<Reply>("/agriculture/chat", {question:text,history,language,provider,location,state,district,commodity,sources,photo:attachment?.data || null}, {timeout: 200000});
      setTurns(t=>t.map((item,i)=>i===t.length-1?{...item,reply:data}:item));
    } catch (err:any) {
      const detail = err.response?.data?.detail;
      setTurns(t=>t.map((item,i)=>i===t.length-1?{...item,error:typeof detail==="string"?detail:"Chat request failed. Check the API server and try again."}:item));
      setQuestion(text);
    } finally {setBusy(false);}
  };

  function choosePhoto(file?: File) {
    setError(""); if (!file) return;
    if (!["image/jpeg","image/png","image/webp"].includes(file.type) || file.size>4*1024*1024) {setError("Choose a JPG, PNG or WebP image up to 4 MB."); if(fileRef.current)fileRef.current.value="";return;}
    const reader = new FileReader(); setReading(true);
    reader.onload = ()=>{setAttachment({ name:file.name, data:String(reader.result) });setProvider("Gemini");setReading(false);if(!question.trim())setQuestion(t("Examine this plant photo. What possible problems do you see, and what should I check next?"));};
    reader.onerror = ()=>{setError("Could not read the image. Try again.");setReading(false);};
    reader.readAsDataURL(file);
  }

  return <div className="ag-workspace">
    <section className="panel ag-conversation">
      <div className="ag-chat-header"><div className="ag-bot-mark"><Sprout size={22}/></div><div><h3>{t("Field assistant")}</h3><p>{t("Crop advice, agricultural data and photo insights")}</p></div><button type="button" className="ag-clear" disabled={busy} onClick={()=>{if(window.confirm(t("Clear this chat history?"))){setTurns([]);setError("");}}} title={t("Clear chat")}><Trash2 size={16}/><span>{t("Clear chat")}</span></button></div>
      <div className="ag-messages" aria-live="polite">
        {!turns.length ? <div className="ag-welcome"><div className="ag-welcome-icon"><Sprout size={34}/></div><h2>{t("How can I help your farm?")}</h2><p>{t("Ask in Marathi, Hindi or English. Add field details and connect data sources for more relevant answers.")}</p><div className="ag-suggestions">{examples.map(ex=><button type="button" key={ex.title} onClick={()=>{setQuestion(t(ex.question));setSources(ex.sources);}}><ex.icon size={20}/><span><strong>{t(ex.title)}</strong><small>{t(ex.question)}</small></span><ArrowRight size={15}/></button>)}</div></div> :
          turns.map((turn,i)=><div className="ag-turn" key={i}><div className="ag-user-message">{turn.photoName&&<div className="ag-file-name"><ImagePlus size={14}/>{turn.photoName}</div>}{turn.question}</div><div className="ag-assistant"><div className="ag-mini-icon"><Sprout size={17}/></div><div className="ag-answer">
            {turn.reply ? <><div className="ag-answer-meta">{turn.reply.provider ? <><b>{turn.reply.provider}</b> · {turn.reply.model}</> : t("Provider unavailable")}</div><div className="ag-answer-text">{turn.reply.answer}</div>{turn.reply.attempts.length>0&&<small className="ag-fallback">{t("Unavailable providers:")} {turn.reply.attempts.join(", ")}</small>}
            {turn.reply.sources.length>0&&<div className="ag-source-list">{turn.reply.sources.map(s=><SourceCard key={s.kind} source={s}/>)}</div>}{turn.reply.status==="ok"&&<button type="button" className="ag-verify" onClick={()=>onVerify(turn.question,turn.reply!.answer)}><ShieldCheck size={15}/> {t("Verify this answer")}</button>}</> : turn.error ? <div className="ag-error">{t(turn.error)}</div> : i===turns.length-1&&busy ? <div className="ag-thinking"><span/><span/><span/> {t("Gathering information…")}</div> : <div className="ag-error">{t("Incomplete request. Ask again.")}</div>}
          </div></div></div>)}
        <div ref={bottom}/>
      </div>
      <form className="ag-composer" onSubmit={submit}>
        {attachment&&<div className="ag-attachment"><img src={attachment.data} alt={t("Selected plant")}/><span>{attachment.name}</span><button type="button" disabled={busy} title={t("Remove attachment")} onClick={()=>{setAttachment(null);if(fileRef.current)fileRef.current.value="";}}><X size={16}/></button></div>}
        {error&&<div className="ag-error" role="alert">{t(String(error))}</div>}
        <textarea aria-label={t("Agriculture question")} placeholder={t("Ask a question about your farm…")} rows={3} maxLength={3000} value={question} onChange={e=>setQuestion(e.target.value)} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==="Enter")e.currentTarget.form?.requestSubmit();}} disabled={busy}/>
        <div className="ag-composer-actions"><div><input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy||reading} onChange={e=>choosePhoto(e.target.files?.[0])} hidden/><button type="button" className="ag-attach-btn" onClick={()=>fileRef.current?.click()} disabled={busy||reading}><ImagePlus size={18}/>{reading?t("Reading photo…"):t("Plant photo")}</button></div><button className="primary" type="submit" disabled={!question.trim()||busy||reading}>{busy?t("Thinking…"):t("Send")} <Send size={16}/></button></div>
      </form>
      <p className="ag-disclaimer">{t("AI guidance may be inaccurate. Check locally before treating crops or applying chemicals. Verify factual claims separately.")}</p>
    </section>
    <aside className="ag-settings">
      <section className="panel ag-settings-panel"><h3><MapPin size={17}/> {t("Farm context")}</h3><p>{t("Optional details for general advice; required for selected data.")}</p><label>{t("City or town (India)")}<input value={location} maxLength={100} onChange={e=>setLocation(e.target.value)} placeholder={t("e.g. Baramati, Maharashtra")} disabled={busy}/></label><label>{t("State")}<input value={state} maxLength={80} onChange={e=>setState(e.target.value)} placeholder={t("Maharashtra")} disabled={busy}/></label><label>{t("District")}<input value={district} maxLength={80} onChange={e=>setDistrict(e.target.value)} placeholder={t("e.g. Pune")} disabled={busy}/></label><label>{t("Crop / commodity (English)")}<input value={commodity} maxLength={80} onChange={e=>setCommodity(e.target.value)} placeholder={t("e.g. Onion")} disabled={busy}/></label></section>
      <section className="panel ag-settings-panel"><h3><Database size={17}/> {t("Data sources")}</h3><p>{t("Select the relevant live data before sending a question.")}</p>{sourceOptions.map(s=><label className="ag-source-toggle" key={s.id}><s.icon size={18}/><span><b>{t(s.name)}</b><small>{t(s.description)}</small></span><input type="checkbox" checked={sources.includes(s.id)} disabled={busy} onChange={e=>setSources(old=>e.target.checked?[...old,s.id]:old.filter(x=>x!==s.id))}/></label>)}</section>
      <section className="panel ag-settings-panel"><h3>{t("Model & language")}</h3><label>{t("AI model")}<select value={provider} onChange={e=>setProvider(e.target.value)} disabled={busy||!!attachment}>{["Auto","Gemini","Llama","OpenAI GPT"].map(p=><option key={p} value={p}>{t(p)}</option>)}</select></label><p>{attachment?t("Photos use Gemini."):t("Auto tries Gemini, Llama and GPT in order if a provider fails.")}</p><label>{t("Answer language")}<select value={language} onChange={e=>setLanguage(e.target.value)} disabled={busy}>{["Marathi","Hindi","English"].map(l=><option key={l} value={l}>{languageName(l)}</option>)}</select></label><small className="ag-settings-note">{t("Chat history stays in this browser tab. Plant photos are sent to Gemini only for analysis and are not saved in chat history.")}</small></section>
    </aside>
  </div>;
}
