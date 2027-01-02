import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Globe2 } from "lucide-react";
import phrases from "./translations.json";

type Language = "en" | "mr" | "hi";
const catalog: Record<string, string[]> = phrases;
const apiNames = { en: "English", mr: "Marathi", hi: "Hindi" } as const;
export function languageName(value: string) {
  return value === "Marathi" ? "मराठी" : value === "Hindi" ? "हिंदी" : value;
}
const LanguageContext = createContext<{language: Language; apiLanguage: typeof apiNames[Language]; setLanguage: (value: Language)=>void; t: (text: string)=>string} | null>(null);
function initial(): Language {
  try {
    const value = localStorage.getItem("tg_language");
    if (value === "en" || value === "hi" || value === "mr") return value;
  } catch { /* storage restricted */ }
  return "en";
}
export function LanguageProvider({children}: {children: ReactNode}) {
  const [language, setLanguage] = useState<Language>(initial);
  useEffect(()=>{
    document.documentElement.lang = language;
    try { localStorage.setItem("tg_language", language); } catch { /* storage restricted */ }
  }, [language]);
  const t = useCallback((text: string) => language === "en" || !Object.prototype.hasOwnProperty.call(catalog,text) ? text : catalog[text][language === "mr" ? 0 : 1] || text, [language]);
  const value = useMemo(()=>({language, apiLanguage:apiNames[language],setLanguage,t}),[language,t]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}
export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error("LanguageProvider is missing");
  return context;
}
export function LanguagePicker() {
  const {language,setLanguage,t}=useLanguage();
  return <label className="language-picker"><Globe2 size={17} aria-hidden="true"/><span>{t("Language")}</span><select aria-label={t("Language")} value={language} onChange={e=>setLanguage(e.target.value as Language)}><option value="mr">मराठी</option><option value="hi">हिंदी</option><option value="en">English</option></select></label>;
}
