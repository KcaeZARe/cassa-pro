import { useState, useEffect, useRef, Fragment } from "react";

// ── PIN SYSTEM v2 — ADMIN + DIPENDENTE ─────────────────────
const ADMIN_PIN_KEY    = "cassapro_pin_admin_hash";
const DIP_PIN_KEY      = "cassapro_pin_dip_hash"; // legacy, non più usato
const DIP_PIN_PREFIX   = "cassapro_dip_pin_"; // cassapro_dip_pin_0, _1, ecc.
const RECOVERY_KEY     = "cassapro_recovery_hash";
const NOME_LOCALE      = "L2"; // nome mostrato in alto, nella schermata PIN e sulle stampe
const SESSION_KEY      = "cassapro_session_v2";
const ATTEMPTS_KEY     = "cassapro_attempts_v2";
const MAX_ATTEMPTS = 5;
const LOCKOUT_MS   = 60 * 1000;

// hash SHA-256
const sha256 = async (str) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
};
const hashPIN      = (pin)  => sha256(pin  + "cassapro_pin_salt_v2");
const hashRecovery = (code) => sha256(code + "cassapro_rec_salt_v2");

// genera codice recovery 24 caratteri leggibile
const genRecoveryCode = () => {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 24; i++) {
    if (i > 0 && i % 6 === 0) code += "-";
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code; // es. ABCD23-EFGH45-IJKL67-MNPQ89
};

// storage helpers
const getAdminHash    = () => localStorage.getItem(ADMIN_PIN_KEY);
const getRecoveryHash = () => localStorage.getItem(RECOVERY_KEY);
const hasAdminPIN     = () => !!getAdminHash();

// PIN per singolo dipendente (per indice)
const getDipIdxPINKey  = (idx) => `${DIP_PIN_PREFIX}${idx}`;
const setDipIdxPIN     = async (idx, pin) => localStorage.setItem(getDipIdxPINKey(idx), await hashPIN(pin));
const removeDipIdxPIN  = (idx) => localStorage.removeItem(getDipIdxPINKey(idx));
const getDipIdxHash    = (idx) => localStorage.getItem(getDipIdxPINKey(idx));
const hasDipIdxPIN     = (idx) => !!getDipIdxHash(idx);
const anyDipPIN        = (count) => Array.from({length:count},(_,i)=>i).some(i=>hasDipIdxPIN(i));
// Trova quale dipendente corrisponde al PIN — ritorna indice o -1
const matchDipPIN = async (pin, count) => {
  const hash = await hashPIN(pin);
  for (let i = 0; i < count; i++) {
    if (getDipIdxHash(i) === hash) return i;
  }
  return -1;
};

const setAdminPIN = async (pin, recoveryCode) => {
  localStorage.setItem(ADMIN_PIN_KEY, await hashPIN(pin));
  localStorage.setItem(RECOVERY_KEY,  await hashRecovery(recoveryCode));
};
const removeAdminPIN = () => {
  localStorage.removeItem(ADMIN_PIN_KEY);
  localStorage.removeItem(RECOVERY_KEY);
};

// sessione: role = "admin" | "dipendente" | null, dipIdx per dipendente
const getSession = () => {
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
    if (!s) return null;
    const maxAge = s.role === "admin" ? 8*60*60*1000 : 12*60*60*1000;
    if (Date.now() - s.ts > maxAge) { sessionStorage.removeItem(SESSION_KEY); return null; }
    return s;
  } catch { return null; }
};
const setSession = (role, dipIdx=null) => sessionStorage.setItem(SESSION_KEY, JSON.stringify({ role, dipIdx, ts: Date.now() }));
const clearSession = () => sessionStorage.removeItem(SESSION_KEY);

// tentativi per ruolo
const getAttempts = (role) => {
  try { return JSON.parse(localStorage.getItem(ATTEMPTS_KEY+"_"+role) || '{"count":0,"ts":0}'); }
  catch { return { count:0, ts:0 }; }
};
const setAttempts = (role, obj) => localStorage.setItem(ATTEMPTS_KEY+"_"+role, JSON.stringify(obj));
const resetAttempts = (role) => localStorage.removeItem(ATTEMPTS_KEY+"_"+role);

// ── Componente schermata PIN ────────────────────────────────
function PINScreen({ mode, role, onSuccess, onCancel, onSwitchRole, onMatchDip, onSuccessDip, dipIdx, noDipPin }) {
  /*
    mode:  "choose_role" | "unlock" | "setup_admin" | "change_admin"
           "setup_dip" | "change_dip" | "recovery"
    role:  "admin" | "dipendente"
  */
  const LEN = 6; // sempre 6 cifre per tutti — admin e dipendenti
  const emptyDigits = () => Array(LEN).fill("");

  const [digits,  setDigits]  = useState(emptyDigits);
  const [confirm, setConfirm] = useState(emptyDigits);
  const [step,    setStep]    = useState("enter"); // "enter" | "confirm" | "show_recovery"
  const [recoveryCode, setRecoveryCode] = useState("");
  const [recoveryInput, setRecoveryInput] = useState("");
  const [error,   setError]   = useState("");
  const [lockout, setLockout] = useState(0);
  const [showReset, setShowReset] = useState(false);
  const refs        = useRef([]);
  const confirmRefs = useRef([]);

  useEffect(() => {
    if (mode === "unlock") {
      const r = role || "admin";
      const a = getAttempts(r);
      if (a.count >= MAX_ATTEMPTS) {
        const rem = Math.ceil((a.ts + LOCKOUT_MS - Date.now()) / 1000);
        if (rem > 0) setLockout(rem); else resetAttempts(r);
      }
    }
  }, [mode, role]);

  useEffect(() => {
    if (lockout <= 0) return;
    const t = setInterval(() => setLockout(s => {
      if (s <= 1) { resetAttempts(role||"admin"); clearInterval(t); return 0; }
      return s - 1;
    }), 1000);
    return () => clearInterval(t);
  }, [lockout]);

  useEffect(() => { setTimeout(() => refs.current[0]?.focus(), 80); }, [mode, step]);

  const handleDigit = (arr, setArr, arrRefs, len, idx, val) => {
    const clean = val.replace(/\D/g,"").slice(-1);
    const next = [...arr]; next[idx] = clean; setArr(next);
    if (clean && idx < len-1) setTimeout(() => arrRefs.current[idx+1]?.focus(), 10);
    if (!clean && idx > 0)    setTimeout(() => arrRefs.current[idx-1]?.focus(), 10);
  };
  const handleKey = (arr, setArr, arrRefs, idx, e) => {
    if (e.key === "Backspace" && !arr[idx] && idx > 0) {
      const next=[...arr]; next[idx-1]=""; setArr(next);
      setTimeout(() => arrRefs.current[idx-1]?.focus(), 10);
    }
  };

  const pin        = digits.join("");
  const confirmPin = confirm.join("");
  const isSetup    = mode.startsWith("setup") || mode.startsWith("change");

  const handleSubmit = async () => {
    setError("");
    const r = role || "admin";

    // ── UNLOCK ──
    if (mode === "unlock") {
      if (r === "dipendente" && onMatchDip) {
        const idx = await onMatchDip(pin);
        if (idx >= 0) {
          resetAttempts(r);
          if (onSuccessDip) onSuccessDip(idx);
          else onSuccess(r, pin);
        } else {
          const a = getAttempts(r);
          const newCount = (a.count||0) + 1;
          setAttempts(r, { count: newCount, ts: Date.now() });
          if (newCount >= MAX_ATTEMPTS) {
            setLockout(Math.ceil(LOCKOUT_MS/1000));
            setError("Troppi tentativi — bloccato 60s");
          } else {
            setError(`PIN errato. Tentativi rimasti: ${MAX_ATTEMPTS - newCount}`);
          }
          setDigits(emptyDigits());
          setTimeout(() => refs.current[0]?.focus(), 50);
        }
        return;
      }
      const expected = getAdminHash();
      const hash = await hashPIN(pin);
      if (hash === expected) {
        resetAttempts(r); setSession(r); onSuccess(r);
      } else {
        const a = getAttempts(r);
        const newCount = (a.count||0) + 1;
        setAttempts(r, { count: newCount, ts: Date.now() });
        if (newCount >= MAX_ATTEMPTS) {
          setLockout(Math.ceil(LOCKOUT_MS/1000));
          setError("Troppi tentativi — bloccato 60s");
        } else {
          setError(`PIN errato. Tentativi rimasti: ${MAX_ATTEMPTS - newCount}`);
        }
        setDigits(emptyDigits());
        setTimeout(() => refs.current[0]?.focus(), 50);
      }
      return;
    }

    // ── RECOVERY ──
    if (mode === "recovery") {
      const clean = recoveryInput.replace(/-/g,"").toUpperCase();
      const hash = await hashRecovery(clean.length === 24 ? clean.match(/.{6}/g).join("-") : recoveryInput.toUpperCase());
      // prova entrambi i formati
      const h1 = await hashRecovery(recoveryInput.toUpperCase().trim());
      const h2 = await hashRecovery(recoveryInput.toUpperCase().trim().replace(/[^A-Z0-9]/g,"").match(/.{1,6}/g)?.join("-")||"");
      if (h1 === getRecoveryHash() || h2 === getRecoveryHash()) {
        removeAdminPIN(); onSuccess("recovery");
      } else {
        setError("Codice non valido. Controlla e riprova.");
      }
      return;
    }

    // ── SETUP / CHANGE ──
    if (step === "enter") {
      if (mode === "setup_admin" || mode === "change_admin") {
        const code = genRecoveryCode();
        setRecoveryCode(code);
        setStep("confirm");
        setConfirm(emptyDigits());
        setTimeout(() => confirmRefs.current[0]?.focus(), 50);
      } else {
        setStep("confirm");
        setConfirm(emptyDigits());
        setTimeout(() => confirmRefs.current[0]?.focus(), 50);
      }
    } else if (step === "confirm") {
      if (pin !== confirmPin) {
        setError("I PIN non coincidono. Riprova.");
        setStep("enter"); setDigits(emptyDigits()); setConfirm(emptyDigits());
        setTimeout(() => refs.current[0]?.focus(), 50);
        return;
      }
      if (mode === "setup_admin" || mode === "change_admin") {
        await setAdminPIN(pin, recoveryCode.replace(/-/g,""));
        setStep("show_recovery");
      } else {
        // Per tutti gli altri modi (setup_dip_idx, change_dip_idx ecc.)
        // passa il pin grezzo a onSuccess così App può salvarlo
        onSuccess("saved", pin);
      }
    }
  };

  // ── RENDER ──
  const DOT_ON  = role === "dipendente" ? "#60a5fa" : "#4ade80";
  const DOT_OFF = "var(--cp-border)";

  const renderDots = (arr) => (
    <div style={{display:"flex",gap:12,justifyContent:"center",margin:"18px 0"}}>
      {arr.map((d,i) => <div key={i} style={{width:14,height:14,borderRadius:"50%",
        background:d?DOT_ON:DOT_OFF, border:`2px solid ${d?DOT_ON:"#334155"}`,transition:"background 0.1s"}}/>)}
    </div>
  );

  const renderInputs = (arr, setArr, arrRefs, active) => (
    <div style={{display:"flex",gap:10,justifyContent:"center",marginBottom:8}}>
      {arr.map((d,i) => (
        <input key={i} ref={el=>arrRefs.current[i]=el}
          type="password" inputMode="numeric" maxLength={1} value={d}
          disabled={!active||lockout>0}
          onChange={e=>handleDigit(arr,setArr,arrRefs,arr.length,i,e.target.value)}
          onKeyDown={e=>handleKey(arr,setArr,arrRefs,i,e)}
          onFocus={e=>e.target.select()}
          style={{width:44,height:54,textAlign:"center",fontSize:22,fontWeight:700,
            background:"var(--cp-bg4)",color:"var(--cp-text)",
            border:`2px solid ${d?DOT_ON:"var(--cp-border)"}`,
            borderRadius:10,outline:"none",caretColor:"transparent",
            fontFamily:"inherit",transition:"border 0.15s",opacity:active?1:0.4}}/>
      ))}
    </div>
  );

  // ── SCHERMATA SCELTA RUOLO ──
  if (mode === "choose_role") {
    return (
      <div style={{minHeight:"100vh",background:"var(--cp-bg)",display:"flex",flexDirection:"column",
        alignItems:"center",justifyContent:"center",fontFamily:"system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",padding:24}}>
        <div style={{background:"var(--cp-bg2)",borderRadius:20,padding:"36px 28px",maxWidth:380,width:"100%",
          border:"1px solid #1e293b",boxShadow:"0 0 60px #4ade8011"}}>
          <div style={{textAlign:"center",marginBottom:28}}>
            <div style={{fontSize:38,lineHeight:1.1,fontWeight:900,letterSpacing:3,color:"var(--cp-oro,#f5c542)",
              fontFamily:"Georgia,'Times New Roman',serif",marginBottom:2}}>{NOME_LOCALE}</div>
            <div style={{fontSize:10.5,color:"var(--cp-text4)",letterSpacing:4}}>CASSA PRO</div>
            <div style={{fontSize:12.5,color:"var(--cp-text4)",letterSpacing:1,marginTop:8}}>CHI SEI?</div>
          </div>
          <div style={{display:"flex",flexDirection:"column",gap:12}}>
            <button onClick={()=>onSuccess("admin")} style={{
              background:"#0a1a0a",color:"#4ade80",border:"2px solid #166534",
              borderRadius:12,padding:"18px 16px",fontSize:14,fontWeight:700,
              cursor:"pointer",fontFamily:"inherit",textAlign:"left"}}>
              <div style={{fontSize:20,marginBottom:4}}>👔</div>
              <div>Titolare / Admin</div>
              <div style={{fontSize:12.5,color:"#4ade8088",fontWeight:400,marginTop:2}}>Accesso completo all'app</div>
            </button>
            <button onClick={()=>onSuccess("dipendente")} style={{
              background:"var(--cp-bg2)",color:"#60a5fa",border:"2px solid #1e3a5f",
              borderRadius:12,padding:"18px 16px",fontSize:14,fontWeight:700,
              cursor:"pointer",fontFamily:"inherit",textAlign:"left"}}>
              <div style={{fontSize:20,marginBottom:4}}>👤</div>
              <div>Dipendente</div>
              <div style={{fontSize:12.5,color:"#60a5fa88",fontWeight:400,marginTop:2}}>Solo inserimento presenze</div>
            </button>
            {noDipPin&&(
              <div style={{background:"#1a0a00",border:"1px solid #713f12",borderRadius:10,
                padding:"10px 14px",fontSize:13,color:"#f97316",fontWeight:700,textAlign:"center"}}>
                ⚠️ Nessun PIN dipendente impostato.<br/>
                <span style={{fontWeight:400,color:"var(--cp-text2)"}}>Chiedi al titolare di configurarlo.</span>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ── SCHERMATA RECOVERY ──
  if (mode === "recovery") {
    return (
      <div style={{minHeight:"100vh",background:"var(--cp-bg)",display:"flex",flexDirection:"column",
        alignItems:"center",justifyContent:"center",fontFamily:"system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",padding:24}}>
        <div style={{background:"var(--cp-bg2)",borderRadius:20,padding:"36px 28px",maxWidth:380,width:"100%",
          border:"1px solid #7c2d12",boxShadow:"0 0 60px #f9731611"}}>
          <div style={{textAlign:"center",marginBottom:20}}>
            <div style={{fontSize:18,fontWeight:800,letterSpacing:2,color:"#f8fafc",marginBottom:4}}>◈ CASSA PRO</div>
            <div style={{fontSize:14,fontWeight:700,color:"#f97316",marginBottom:8}}>🔑 RECUPERO ACCESSO</div>
            <div style={{fontSize:12.5,color:"var(--cp-text3)"}}>Inserisci il codice di emergenza che hai salvato al momento del setup</div>
          </div>
          <input type="text" value={recoveryInput} onChange={e=>setRecoveryInput(e.target.value.toUpperCase())}
            placeholder="es. ABCD23-EFGH45-IJKL67-MNPQ89"
            style={{width:"100%",background:"var(--cp-bg4)",color:"#f97316",border:"1px solid #7c2d12",
              borderRadius:8,padding:"12px 14px",fontSize:13,fontFamily:"inherit",
              boxSizing:"border-box",letterSpacing:1,marginBottom:8}}/>
          {error&&<div style={{color:"#f87171",fontSize:13,textAlign:"center",marginBottom:8}}>{error}</div>}
          <div style={{display:"flex",flexDirection:"column",gap:8}}>
            <button onClick={handleSubmit} disabled={recoveryInput.length<10}
              style={{width:"100%",background:"#7c2d12",color:"#fed7aa",border:"1px solid #c2410c",
                borderRadius:10,padding:13,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit",
                opacity:recoveryInput.length<10?0.5:1}}>
              Reimposta accesso
            </button>
            {onCancel&&<button onClick={onCancel} style={{width:"100%",background:"transparent",color:"var(--cp-text4)",
              border:"1px solid #1e293b",borderRadius:10,padding:11,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              Annulla
            </button>}
          </div>
        </div>
      </div>
    );
  }

  // ── SHOW RECOVERY CODE dopo setup ──
  if (step === "show_recovery") {
    return (
      <div style={{minHeight:"100vh",background:"var(--cp-bg)",display:"flex",flexDirection:"column",
        alignItems:"center",justifyContent:"center",fontFamily:"system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",padding:24}}>
        <div style={{background:"var(--cp-bg2)",borderRadius:20,padding:"36px 28px",maxWidth:380,width:"100%",
          border:"2px solid #f97316",boxShadow:"0 0 60px #f9731622"}}>
          <div style={{textAlign:"center",marginBottom:20}}>
            <div style={{fontSize:18,fontWeight:800,letterSpacing:2,color:"#f8fafc",marginBottom:4}}>◈ CASSA PRO</div>
            <div style={{fontSize:14,fontWeight:700,color:"#f97316",marginBottom:8}}>🔑 CODICE DI EMERGENZA</div>
            <div style={{fontSize:12.5,color:"var(--cp-text2)",lineHeight:1.6}}>
              <b style={{color:"#fbbf24"}}>SALVALO ORA</b> — screenshot, notes, carta.<br/>
              Senza questo codice, se dimentichi il PIN admin non puoi più accedere.
            </div>
          </div>
          <div style={{background:"var(--cp-bg4)",border:"2px dashed #f97316",borderRadius:12,padding:"18px 14px",
            textAlign:"center",marginBottom:20}}>
            <div style={{fontSize:18,fontWeight:800,letterSpacing:3,color:"#fb923c",fontFamily:"monospace"}}>
              {recoveryCode}
            </div>
          </div>
          <button onClick={()=>{ setSession("admin"); onSuccess("admin"); }}
            style={{width:"100%",background:"var(--cp-bg3)",color:"#4ade80",border:"1px solid #166534",
              borderRadius:10,padding:14,fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
            ✅ L'ho salvato — Entra
          </button>
        </div>
      </div>
    );
  }

  // ── SCHERMATA PIN (unlock / setup / change) ──
  const titleMap = {
    unlock:       role==="dipendente" ? "👤 ACCESSO DIPENDENTE" : "🔐 ACCESSO ADMIN",
    setup_admin:  "⚙️ IMPOSTA PIN ADMIN",
    change_admin: "🔄 CAMBIA PIN ADMIN",
    setup_dip:    "⚙️ IMPOSTA PIN DIPENDENTE",
    change_dip:   "🔄 CAMBIA PIN DIPENDENTE",
  };
  const subMap = {
    unlock:       role==="dipendente" ? "PIN a 6 cifre" : "PIN a 6 cifre",
    setup_admin:  step==="enter" ? "Scegli un PIN a 6 cifre" : "Conferma PIN",
    change_admin: step==="enter" ? "Nuovo PIN a 6 cifre" : "Conferma nuovo PIN",
    setup_dip:    step==="enter" ? "Scegli un PIN a 6 cifre" : "Conferma PIN",
    change_dip:   step==="enter" ? "Nuovo PIN a 6 cifre" : "Conferma nuovo PIN",
  };

  const accentColor = role==="dipendente" ? "#60a5fa" : "#4ade80";
  const borderColor = role==="dipendente" ? "var(--cp-border2)" : "#166534";
  const bgColor     = role==="dipendente" ? "var(--cp-bg2)" : "var(--cp-bg3)";

  return (
    <div style={{minHeight:"100vh",background:"var(--cp-bg)",display:"flex",flexDirection:"column",
      alignItems:"center",justifyContent:"center",fontFamily:"system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",padding:24}}>
      <div style={{background:"var(--cp-bg2)",borderRadius:20,padding:"36px 32px 28px",maxWidth:380,width:"100%",
        border:`1px solid ${borderColor}`,boxShadow:`0 0 60px ${accentColor}11`}}>

        {/* MODAL RESET EMERGENZA */}
        {showReset&&(
          <div style={{position:"fixed",inset:0,background:"#000000cc",zIndex:100,display:"flex",
            alignItems:"center",justifyContent:"center",padding:24}}>
            <div style={{background:"#1a0505",border:"2px solid #f87171",borderRadius:16,padding:24,maxWidth:320,width:"100%"}}>
              <div style={{fontSize:15,fontWeight:800,color:"#f87171",marginBottom:8}}>⚠️ Reset Emergenza</div>
              <div style={{fontSize:13,color:"var(--cp-text2)",marginBottom:20,lineHeight:1.6}}>
                Tutti i PIN verranno rimossi.<br/>
                <b style={{color:"#fbbf24"}}>I dati NON verranno cancellati.</b>
              </div>
              <div style={{display:"flex",gap:10}}>
                <button onClick={()=>{
                  Object.keys(localStorage)
                    .filter(k=>k.startsWith("cassapro_pin")||k.startsWith("cassapro_dip_pin")||k.startsWith("cassapro_recovery"))
                    .forEach(k=>localStorage.removeItem(k));
                  sessionStorage.clear();
                  window.location.reload();
                }} style={{flex:1,background:"#7f1d1d",color:"#fca5a5",border:"none",borderRadius:8,
                  padding:12,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                  Sì, resetta PIN
                </button>
                <button onClick={()=>setShowReset(false)}
                  style={{flex:1,background:"var(--cp-border)",color:"var(--cp-text2)",border:"none",borderRadius:8,
                    padding:12,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
                  Annulla
                </button>
              </div>
            </div>
          </div>
        )}

        <div style={{textAlign:"center",marginBottom:24}}>
          {/* Logo — tocca 7 volte per reset emergenza */}
          <div onClick={()=>{
              const now = Date.now();
              if (!window._pinTaps) window._pinTaps = [];
              window._pinTaps = window._pinTaps.filter(t=>now-t<3000);
              window._pinTaps.push(now);
              if (window._pinTaps.length >= 7) { window._pinTaps = []; setShowReset(true); }
            }}
            style={{marginBottom:8,cursor:"default",userSelect:"none"}}>
            <div style={{fontSize:38,lineHeight:1.1,fontWeight:900,letterSpacing:3,color:"var(--cp-oro,#f5c542)",
              fontFamily:"Georgia,'Times New Roman',serif",textShadow:"none"}}>
              {NOME_LOCALE}
            </div>
            <div style={{fontSize:10.5,color:"var(--cp-text4)",letterSpacing:4,marginTop:2}}>CASSA PRO</div>
          </div>
          <div style={{fontSize:13,fontWeight:700,color:accentColor,letterSpacing:1.5,marginBottom:6}}>{titleMap[mode]}</div>
          <div style={{fontSize:12.5,color:"var(--cp-text3)"}}>{subMap[mode]}</div>
        </div>

        {lockout>0&&<div style={{textAlign:"center",color:"#f87171",fontSize:13,fontWeight:700,marginBottom:12}}>
          🔒 Bloccato — riprova tra {lockout}s
        </div>}

        {step==="enter"
          ? <>{renderDots(digits)}{renderInputs(digits,setDigits,refs,lockout===0)}</>
          : <>{renderDots(confirm)}{renderInputs(confirm,setConfirm,confirmRefs,true)}</>
        }

        {error&&<div style={{color:"#f87171",fontSize:13,textAlign:"center",marginTop:8,marginBottom:4}}>{error}</div>}

        <div style={{display:"flex",flexDirection:"column",gap:10,marginTop:20}}>
          <button onClick={handleSubmit}
            disabled={lockout>0||(step==="enter"?pin.length<LEN:confirmPin.length<LEN)}
            style={{width:"100%",background:bgColor,color:accentColor,border:`1px solid ${borderColor}`,
              borderRadius:10,padding:14,fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:"inherit",
              opacity:((step==="enter"?pin.length:confirmPin.length)<LEN||lockout>0)?0.5:1}}>
            {isSetup?(step==="enter"?"Continua →":"✅ Salva PIN"):"Accedi"}
          </button>

          {/* Recovery solo per admin unlock */}
          {mode==="unlock"&&role!=="dipendente"&&getRecoveryHash()&&(
            <button onClick={()=>onCancel("recovery")} style={{width:"100%",background:"transparent",
              color:"#f97316",border:"1px solid #7c2d12",borderRadius:10,padding:11,
              fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              🔑 Ho dimenticato il PIN
            </button>
          )}
          {/* Dipendente: tasto indietro per tornare alla scelta ruolo */}
          {mode==="unlock"&&role==="dipendente"&&(
            <button onClick={()=>onCancel&&onCancel()} style={{width:"100%",background:"transparent",
              color:"var(--cp-text4)",border:"1px solid #1e293b",borderRadius:10,padding:11,
              fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              ← Torna alla scelta ruolo
            </button>
          )}
          {onCancel&&typeof onCancel==="function"&&mode!=="unlock"&&(
            <button onClick={()=>onCancel()} style={{width:"100%",background:"transparent",color:"var(--cp-text4)",
              border:"1px solid #1e293b",borderRadius:10,padding:11,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              Annulla
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── GOOGLE DRIVE SYNC ──────────────────────────────────────
const GDRIVE_CLIENT_ID = process.env.REACT_APP_GOOGLE_CLIENT_ID || "";
const GDRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const GDRIVE_FILE_NAME = "cassa-pro-backup.json";

const gdriveAuth = () => new Promise((resolve, reject) => {
  const client = window.google?.accounts?.oauth2?.initTokenClient({
    client_id: GDRIVE_CLIENT_ID,
    scope: GDRIVE_SCOPE,
    callback: (resp) => resp.error ? reject(resp) : resolve(resp.access_token),
    error_callback: (err) => reject(err), // finestra di Google chiusa o bloccata
  });
  if (!client) { reject("Google API non caricata"); return; }
  client.requestAccessToken();
});

// Se Google risponde con un errore mi fermo: prima l'errore veniva scambiato per dati
const gdriveJson = async (res) => {
  if (!res.ok) throw new Error(`Google Drive: errore ${res.status}`);
  return res.json();
};
// Ultimo backup su Drive (esclusi quelli nel cestino): { id, modifiedTime } oppure null
const gdriveFindFile = async (token) => {
  const q = encodeURIComponent(`name='${GDRIVE_FILE_NAME}' and trashed=false`);
  const data = await gdriveJson(await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&spaces=drive&orderBy=modifiedTime%20desc&fields=files(id,modifiedTime)`,
    { headers: { Authorization: `Bearer ${token}` } }));
  return data.files?.[0] || null;
};

const gdriveSave = async (token, dataStr, fileId) => {
  const meta = JSON.stringify({ name: GDRIVE_FILE_NAME, mimeType: "application/json" });
  const body = new FormData();
  body.append("metadata", new Blob([meta], { type: "application/json" }));
  body.append("file", new Blob([dataStr], { type: "application/json" }));
  const url = `https://www.googleapis.com/upload/drive/v3/files${fileId ? `/${fileId}` : ""}?uploadType=multipart&fields=id,modifiedTime`;
  return gdriveJson(await fetch(url, { method: fileId ? "PATCH" : "POST", headers: { Authorization: `Bearer ${token}` }, body }));
};

const gdriveLoad = async (token, fileId) => gdriveJson(await fetch(
  `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, { headers: { Authorization: `Bearer ${token}` } }));

const STORAGE_KEY = "cassapro_v4";
// Normalizza ricorsivamente tutti i valori stringa numerici — virgola → punto
// Un importo scritto all'italiana → numero leggibile dal programma:
// "1.250" → 1250 · "1.250,50" → 1250.50 · "1250,5" → 1250.5 · "12.5" resta 12.5
const normTerm = (t) => {
  if (t.includes(",")) {
    const x = t.replace(/\./g, "").replace(",", ".");
    return /\.\d{3,}$/.test(x) ? String(Math.round(parseFloat(x) * 100) / 100) : x; // max 2 decimali
  }
  if (/^[1-9]\d{0,2}(\.\d{3})+\.\d{1,2}$/.test(t)) { const i = t.lastIndexOf("."); return t.slice(0, i).replace(/\./g, "") + t.slice(i); }
  return /^[1-9]\d{0,2}(\.\d{3})+$/.test(t) ? t.replace(/\./g, "") : t;
};
const normImporto = (v) => String(v ?? "").replace(/\s/g, "").replace(/[\d.,]+/g, normTerm);
const normDecimals = (obj) => {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === "string") return /^-?\d+,\d+$/.test(obj.trim()) ? normImporto(obj) : obj;
  if (Array.isArray(obj)) return obj.map(normDecimals);
  if (typeof obj === "object") {
    const out = {};
    for (const k in obj) out[k] = normDecimals(obj[k]);
    return out;
  }
  return obj;
};
const load = () => {
  let r = null;
  try { r = localStorage.getItem(STORAGE_KEY); return r ? normDecimals(JSON.parse(r)) : {}; }
  catch { try { if (r) localStorage.setItem("cassapro_dati_illeggibili", r); } catch {} return {}; } // non li butto via
};
let avvisoMemoria = false;
const persist = (d) => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(d)); avvisoMemoria = false; return true; }
  catch {
    if (!avvisoMemoria) { avvisoMemoria = true; alert("⚠️ NON SALVATO: la memoria del telefono per questa app è piena o bloccata. Fai subito un backup (Totali → Backup JSON) prima di chiudere."); }
    return false;
  }
};
// Un backup è valido solo se contiene davvero dati di Cassa Pro
const datiValidi = (d) => !!d && typeof d === "object" && !Array.isArray(d) && !d.error &&
  Object.keys(d).some(k => /^\d{4}-\d{2}-\d{2}$/.test(k) || /^(personale|aggi|versamenti)_\d{4}_\d{1,2}$/.test(k));
// Copia dei dati attuali prima di sostituirli, per poter tornare indietro
const COPIA_KEY = "cassapro_copia_prima";
const copiaPrima = () => { try { const r = localStorage.getItem(STORAGE_KEY); if (r && datiValidi(JSON.parse(r))) localStorage.setItem(COPIA_KEY, r); } catch {} };

// Legge un importo. Accetta anche somme scritte nella casella, es. "300+450" o "300+450-20"
// (così puoi segnare a mezzogiorno e aggiungere la sera senza fare il conto a mano)
const SOMMA_RE = /^[-+]?\d*\.?\d+(?:[-+]\d*\.?\d+)*[-+]?$/;
const parseNum = (v) => {
  if (typeof v === "number") return v;
  const s = normImporto(v);
  if (s === "") return NaN;
  if (SOMMA_RE.test(s) && /\d[-+]\d|\d[-+]\.\d/.test(s)) {
    return (s.replace(/[-+]$/, "").match(/[-+]?\d*\.?\d+/g) || []).reduce((t, x) => t + parseFloat(x), 0);
  }
  return parseFloat(s);
};
const isSomma = (v) => typeof v === "string" && SOMMA_RE.test(normImporto(v)) && /\d\s*[-+]\s*[\d.,]/.test(v);
const n = (v) => { const x = parseNum(v ?? 0); return isNaN(x) ? 0 : x; };
const eur = (v, plus) => {
  const x = parseNum(v);
  if (isNaN(x)) return "—";
  const abs = Math.abs(x).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" });
  if (x < 0) return "−€ " + abs;
  return (plus && x > 0 ? "+" : "") + "€ " + abs;
};
const ec = (v) => n(v) >= 0 ? "#4ade80" : "#f87171";
const MONTHS = ["Gennaio","Febbraio","Marzo","Aprile","Maggio","Giugno","Luglio","Agosto","Settembre","Ottobre","Novembre","Dicembre"];
const dim = (y, m) => new Date(y, m + 1, 0).getDate();
const dk = (y, m, d) => `${y}-${String(m+1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
const nextDk = (y, m, d) => { const dt = new Date(y, m, d + 1); return dk(dt.getFullYear(), dt.getMonth(), dt.getDate()); };
const mk = (y, m) => `aggi_${y}_${m}`;
const vk = (y, m) => `versamenti_${y}_${m}`;

const pk = (y, m) => `personale_${y}_${m}`;
// I dipendenti sono salvati mese per mese. In un mese nuovo (es. gennaio) la lista non c'è ancora:
// la prendo dall'ultimo mese precedente che ce l'ha, con gli stessi ID (così PIN e presenze restano collegati).
// Viene salvata nel mese nuovo alla prima modifica.
// "27/12/2026" + 1 mese → "27/01/2027" (se il giorno non esiste, l'ultimo del mese)
const spostaMesi = (data, mesi) => {
  const r = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(data || "").trim());
  if (!r) return data || "";
  const t = (+r[3]) * 12 + (+r[2]) - 1 + mesi, y = Math.floor(t / 12), m = t % 12;
  return `${String(Math.min(+r[1], dim(y, m))).padStart(2, "0")}/${String(m + 1).padStart(2, "0")}/${y}`;
};
const personaleDelMese = (all, y, m) => {
  const cur = all[pk(y, m)] || {};
  if ((cur.dipendenti || []).length > 0 || cur.svuotato) return { dipendenti: [], presenze: {}, ...cur }; // "svuotato": li hai tolti tu
  const target = y * 12 + m;
  let best = null, bestVal = -1;
  Object.keys(all).forEach(k => {
    const mm = /^personale_(\d{4})_(\d{1,2})$/.exec(k);
    if (!mm) return;
    const v = (+mm[1]) * 12 + (+mm[2]);
    if (v < target && v > bestVal && (all[k]?.dipendenti || []).length > 0) { best = all[k]; bestVal = v; }
  });
  return { ...cur, presenze: cur.presenze || {}, dipendenti: best ? best.dipendenti.map(d => ({ ...d, data_pagamento: spostaMesi(d.data_pagamento, target - bestVal) })) : [] };
};
// Ore in formato leggibile: 7.75 → "7h45", 8 → "8h"
const fmtOre = (h) => {
  const min = Math.round(n(h) * 60);
  const H = Math.floor(min / 60), M = min % 60;
  return M ? `${H}h${String(M).padStart(2, "0")}` : `${H}h`;
};
const pgk = () => "pagamenti_globali";
const emptyPagamento = () => ({ motivo:"", importo:"", data_scadenza:"", pagato:false, data_pagato:"" });

const emptyDipendente = () => ({
  id: "d"+Date.now()+Math.floor(Math.random()*1000), // ID unico permanente — mai riusato
  nome:"", ruolo:"bar", stipendio:"", ore_mensili:"", turni_mensili:"",
  maggiorazione:"25", data_pagamento:"" });
// ID dipendente: per chi esiste già senza id, la migrazione assegna id=indice (così i dati storici restano collegati)
const dipId = (dip, idx) => dip?.id ?? String(idx);

// ── ORARI ────────────────────────────────────────────────────
// Scrivi l'orario come vuoi: "8" → 08:00, "830" → 08:30, "17.30" / "17,30" / "17 30" → 17:30, "1730" → 17:30
const fmtOra = (t) => {
  const s = String(t ?? "").trim().replace(/[;.,\s]+/g, ":").replace(/[^0-9:]/g, "");
  if (!s) return "";
  let h, m;
  if (s.includes(":")) { const parts = s.split(":"); h = parts[0]; m = parts[1] || "0"; if (m.length === 1) m = m + "0"; }
  else if (s.length <= 2) { h = s; m = "0"; }
  else if (s.length === 3) { h = s.slice(0, 1); m = s.slice(1); }
  else { h = s.slice(0, 2); m = s.slice(2, 4); }
  const H = parseInt(h, 10), M = parseInt(m, 10);
  if (isNaN(H) || isNaN(M) || H > 24 || M > 59) return s; // non valido: lo lascio com'è
  return `${String(H).padStart(2, "0")}:${String(M).padStart(2, "0")}`;
};
const minutiOra = (t) => { const f = /^(\d{1,2}):(\d{2})$/.exec(fmtOra(t)); return f ? (+f[1]) * 60 + (+f[2]) : NaN; };
// Ore di un turno. Se l'uscita è prima dell'entrata il turno passa la mezzanotte (es. 18:00–02:00 = 8 ore)
const oreTurno = (e, u) => {
  if (!e || !u) return 0;
  const a = minutiOra(e), b = minutiOra(u);
  if (isNaN(a) || isNaN(b)) return 0;
  let d = b - a; if (d < 0) d += 1440;
  return d / 60;
};
// Ore del giorno: ore manuali se inserite, altrimenti 1° turno + 2° turno (spezzato)
const oreGiorno = (p) => {
  if (!p) return 0;
  if (n(p.ore_manuali) > 0) return n(p.ore_manuali);
  return oreTurno(p.entrata, p.uscita) + oreTurno(p.entrata2, p.uscita2);
};
const isSpezzato = (p) => !!p && (p.spezzato || p.entrata2 || p.uscita2);
const testoOrari = (p) => [
  p.entrata ? `${p.entrata}–${p.uscita || "?"}` : "",
  p.entrata2 ? `${p.entrata2}–${p.uscita2 || "?"}` : "",
].filter(Boolean).join(" / ");

// Paga del mese di un dipendente — unico calcolo usato da app ed Excel
const oreContratto = (v) => { const x = n(v); return x > 744 ? x / 1000 : x; }; // un mese ha al massimo 744 ore
const pagaMese = (dip, idx, personale, year, month) => {
  const vuoto = { ore:0, turni:0, turniTot:0, paga:0, straordinari:0, anticipi:0, totale:0, compensoUnitario:0 };
  if (!dip) return vuoto;
  const ruolo = dip.ruolo || "bar";
  const giorni = new Date(year, month + 1, 0).getDate();
  let ore = 0, turni = 0, strao = 0, anticipi = 0;
  for (let d = 1; d <= giorni; d++) {
    const key = `${dipId(dip, idx)}_${year}_${String(month + 1).padStart(2, "0")}_${String(d).padStart(2, "0")}`;
    const p = (personale.presenze || {})[key] || {};
    if (ruolo === "bar") { if (p.tipo === "lavoro" || !p.tipo) ore += oreGiorno(p); }
    else { if (p.turno_pranzo) turni++; if (p.turno_cena) turni++; ore += oreGiorno(p); }
    strao += n(p.straordinari); anticipi += n(p.anticipo);
  }
  if (ruolo === "bar") {
    const tariffa = oreContratto(dip.ore_mensili) > 0 ? n(dip.stipendio) / oreContratto(dip.ore_mensili) : 0;
    const paga = ore * tariffa;
    return { ore, turni:0, turniTot:0, paga, straordinari:strao, anticipi, totale:paga + strao - anticipi, compensoUnitario:tariffa };
  }
  const compenso = n(dip.turni_mensili) > 0 ? n(dip.stipendio) / n(dip.turni_mensili) : 0;
  const paga = turni * compenso;
  return { ore, turni, turniTot:n(dip.turni_mensili), paga, straordinari:strao, anticipi, totale:paga + strao - anticipi, compensoUnitario:compenso };
};

// ── STAMPA ORARI ─────────────────────────────────────────────
const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
// Dati del foglio presenze di un dipendente (usati sia dalla stampa sia dal PDF)
const foglioPresenze = (dip, idx, personale, year, month) => {
  const risto = (dip.ruolo || "bar") === "risto";
  const giorni = new Date(year, month + 1, 0).getDate();
  const nomiTipo = { lavoro:"Lavoro", malattia:"Malattia", permesso:"Permesso", assenza:"Assenza", ferie:"Ferie" };
  const conta = { lavoro:0, malattia:0, permesso:0, assenza:0, ferie:0 };
  let oreTot = 0, turni = 0;
  const righe = [];
  for (let d = 1; d <= giorni; d++) {
    const key = `${dipId(dip, idx)}_${year}_${String(month + 1).padStart(2, "0")}_${String(d).padStart(2, "0")}`;
    const p = (personale.presenze || {})[key] || {};
    const data = new Date(year, month, d);
    const tipo = risto ? "lavoro" : (p.tipo || "lavoro");
    const haOrario = !!(p.entrata || p.uscita || p.entrata2 || p.uscita2 || n(p.ore_manuali) > 0);
    const ore = tipo === "lavoro" ? oreGiorno(p) : 0;
    if (risto) { if (p.turno_pranzo) turni++; if (p.turno_cena) turni++; if (p.turno_pranzo || p.turno_cena || haOrario) conta.lavoro++; }
    else if (tipo === "lavoro") { if (haOrario) conta.lavoro++; }
    else conta[tipo] = (conta[tipo] || 0) + 1;
    oreTot += ore;
    const orari = tipo === "lavoro";
    righe.push({
      giorno: `${data.toLocaleDateString("it-IT", { weekday:"short" })} ${d}`, domenica: data.getDay() === 0,
      pranzo: !!p.turno_pranzo, cena: !!p.turno_cena,
      e1: orari ? (p.entrata || "") : "", u1: orari ? (p.uscita || "") : "",
      e2: orari ? (p.entrata2 || "") : "", u2: orari ? (p.uscita2 || "") : "",
      ore: ore > 0 ? fmtOre(ore) + (n(p.ore_manuali) > 0 ? "*" : "") : "",
      tipo: tipo === "lavoro" ? "" : (nomiTipo[tipo] || tipo), nota: p.nota || "",
    });
  }
  return { risto, righe, oreTot, turni, conta, nome: dip.nome || `Dipendente ${idx + 1}`,
    contratto: risto ? n(dip.turni_mensili) : oreContratto(dip.ore_mensili) };
};

const stampaOrari = (indici, personale, year, month, MONTHS) => {
  const dips = personale.dipendenti || [];
  const fogli = indici.map(idx => {
    const dip = dips[idx]; if (!dip) return "";
    const f = foglioPresenze(dip, idx, personale, year, month);
    const intest = f.risto
      ? `<tr><th>Giorno</th><th>Pranzo</th><th>Cena</th><th>Entrata</th><th>Uscita</th><th>Entrata 2</th><th>Uscita 2</th><th>Ore</th><th>Note</th></tr>`
      : `<tr><th>Giorno</th><th>Entrata</th><th>Uscita</th><th>Entrata 2</th><th>Uscita 2</th><th>Ore</th><th>Tipo / Note</th></tr>`;
    const righe = f.righe.map(r => {
      const dom = r.domenica ? ' class="dom"' : "";
      const orari = `<td class="c">${escHtml(r.e1)}</td><td class="c">${escHtml(r.u1)}</td><td class="c">${escHtml(r.e2)}</td><td class="c">${escHtml(r.u2)}</td><td class="r b">${r.ore}</td>`;
      return f.risto
        ? `<tr${dom}><td>${r.giorno}</td><td class="c">${r.pranzo ? "✓" : ""}</td><td class="c">${r.cena ? "✓" : ""}</td>${orari}<td>${escHtml(r.nota)}</td></tr>`
        : `<tr${dom}><td>${r.giorno}</td>${orari}<td>${r.tipo ? `<b>${r.tipo}</b> ` : ""}${escHtml(r.nota)}</td></tr>`;
    }).join("");
    const totali = f.risto
      ? `<div class="tot"><span>Turni svolti: <b>${f.turni}</b>${f.contratto ? ` su ${f.contratto}` : ""}</span><span>Ore lavorate: <b>${fmtOre(f.oreTot)}</b></span><span>Giorni lavorati: <b>${f.conta.lavoro}</b></span></div>`
      : `<div class="tot"><span>Ore lavorate: <b>${fmtOre(f.oreTot)}</b>${f.contratto ? ` su ${f.contratto}` : ""}</span>
         <span>Giorni lavorati: <b>${f.conta.lavoro}</b></span><span>Ferie: <b>${f.conta.ferie}</b></span>
         <span>Permessi: <b>${f.conta.permesso}</b></span><span>Malattia: <b>${f.conta.malattia}</b></span><span>Assenze: <b>${f.conta.assenza}</b></span></div>
         <div class="nota">* ore inserite a mano</div>`;
    return `<section>
      <div class="testa"><div><div class="tit">Foglio presenze — ${MONTHS[month]} ${year}</div>
        <div class="nome">${escHtml(f.nome)}</div></div><div class="loc">${escHtml(NOME_LOCALE)}</div></div>
      <table>${intest}${righe}</table>${totali}
      <div class="firme"><div>Firma dipendente</div><div>Firma titolare</div></div></section>`;
  }).join("");
  const html = `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Presenze ${MONTHS[month]} ${year}</title><style>
@page { size: A4; margin: 10mm; }
* { box-sizing: border-box; } body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #111; margin: 0; padding: 10px; }
section { page-break-after: always; } section:last-child { page-break-after: auto; }
.testa { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #111; padding-bottom: 4px; margin-bottom: 6px; }
.tit { font-size: 12px; text-transform: uppercase; letter-spacing: .5px; color: #444; font-weight: 700; } .nome { font-size: 20px; font-weight: 800; } .loc { font-size: 12px; color: #444; font-weight: 700; }
table { width: 100%; border-collapse: collapse; font-size: 10.5px; } th, td { border: 1px solid #999; padding: 2.5px 5px; }
th { background: #eee; text-align: left; font-size: 10px; text-transform: uppercase; } .c { text-align: center; } .r { text-align: right; } .b { font-weight: 700; }
tr.dom td { background: #f4f4f4; } td { white-space: nowrap; } td:last-child { white-space: normal; }
.tot { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 8px; font-size: 12px; } .nota { font-size: 10px; color: #666; margin-top: 3px; }
.firme { display: flex; gap: 40px; margin-top: 34px; font-size: 11px; color: #444; } .firme div { flex: 1; border-top: 1px solid #111; padding-top: 4px; }
.barra { margin-bottom: 10px; } .barra button { font-size: 16px; padding: 10px 18px; font-weight: 700; }
@media print { .barra { display: none; } body { padding: 0; } }
</style></head><body><div class="barra"><button onclick="window.print()">🖨️ Stampa / Salva PDF</button></div>${fogli}
<script>setTimeout(function(){ window.print(); }, 400);</script></body></html>`;
  const w = window.open("", "_blank");
  if (w) { w.document.open(); w.document.write(html); w.document.close(); return; }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  a.download = `Presenze ${MONTHS[month]} ${year}.html`;
  a.click();
};

// ── PDF DA CONDIVIDERE (WhatsApp, email, Drive…) ──────────────
const caricaScript = (src, pronto) => new Promise((resolve, reject) => {
  if (pronto()) return resolve();
  const sc = document.createElement("script");
  sc.src = src; sc.onload = () => pronto() ? resolve() : reject(new Error(src)); sc.onerror = () => reject(new Error(src));
  document.head.appendChild(sc);
});
const loadPDF = async () => {
  await caricaScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js", () => !!window.jspdf?.jsPDF);
  await caricaScript("https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js",
    () => !!(window.jspdf?.jsPDF?.API?.autoTable));
  return window.jspdf.jsPDF;
};
// testo per i font standard del PDF (niente emoji)
const pdfTxt = (v) => String(v ?? "").replace(/[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2019\u20AC]/g, "");
const pdfOrari = async (indici, personale, year, month, MONTHS) => {
  let jsPDF;
  try { jsPDF = await loadPDF(); }
  catch { alert("Impossibile creare il PDF: controlla la connessione e riprova."); return; }
  const dips = personale.dipendenti || [];
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  let prima = true;
  indici.forEach(idx => {
    const dip = dips[idx]; if (!dip) return;
    const f = foglioPresenze(dip, idx, personale, year, month);
    if (!prima) doc.addPage(); prima = false;
    doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(80);
    doc.text(pdfTxt(`FOGLIO PRESENZE — ${MONTHS[month].toUpperCase()} ${year}`), 12, 13);
    doc.text(NOME_LOCALE, 198, 13, { align: "right" });
    doc.setFontSize(16); doc.setTextColor(0); doc.text(pdfTxt(f.nome), 12, 20);
    doc.setDrawColor(0); doc.setLineWidth(0.5); doc.line(12, 22.5, 198, 22.5);
    const head = f.risto
      ? [["Giorno", "Pranzo", "Cena", "Entrata", "Uscita", "Entrata 2", "Uscita 2", "Ore", "Note"]]
      : [["Giorno", "Entrata", "Uscita", "Entrata 2", "Uscita 2", "Ore", "Tipo / Note"]];
    const body = f.righe.map(r => f.risto
      ? [r.giorno, r.pranzo ? "X" : "", r.cena ? "X" : "", r.e1, r.u1, r.e2, r.u2, r.ore, pdfTxt(r.nota)]
      : [r.giorno, r.e1, r.u1, r.e2, r.u2, r.ore, pdfTxt([r.tipo, r.nota].filter(Boolean).join(" · "))]);
    doc.autoTable({
      head, body, startY: 25, margin: { left: 12, right: 12 }, theme: "grid",
      styles: { font: "helvetica", fontSize: 8, cellPadding: 1.1, lineColor: 150, lineWidth: 0.1, textColor: 0 },
      headStyles: { fillColor: [230, 230, 230], textColor: 0, fontStyle: "bold", fontSize: 7.5 },
      columnStyles: f.risto ? { 1:{halign:"center"}, 2:{halign:"center"}, 3:{halign:"center"}, 4:{halign:"center"}, 5:{halign:"center"}, 6:{halign:"center"}, 7:{halign:"right",fontStyle:"bold"} }
                            : { 1:{halign:"center"}, 2:{halign:"center"}, 3:{halign:"center"}, 4:{halign:"center"}, 5:{halign:"right",fontStyle:"bold"} },
      didParseCell: (c) => { if (c.section === "body" && f.righe[c.row.index]?.domenica) c.cell.styles.fillColor = [244, 244, 244]; },
    });
    let y = doc.lastAutoTable.finalY + 6;
    doc.setFont("helvetica", "normal"); doc.setFontSize(10);
    const tot = f.risto
      ? `Turni svolti: ${f.turni}${f.contratto ? ` su ${f.contratto}` : ""}     Ore lavorate: ${fmtOre(f.oreTot)}     Giorni lavorati: ${f.conta.lavoro}`
      : `Ore lavorate: ${fmtOre(f.oreTot)}${f.contratto ? ` su ${f.contratto}` : ""}     Giorni lavorati: ${f.conta.lavoro}     Ferie: ${f.conta.ferie}     Permessi: ${f.conta.permesso}     Malattia: ${f.conta.malattia}     Assenze: ${f.conta.assenza}`;
    doc.text(pdfTxt(tot), 12, y, { maxWidth: 186 });
    if (f.righe.some(r => r.ore.endsWith("*"))) { doc.setFontSize(8); doc.setTextColor(100); doc.text("* ore inserite a mano", 12, y + 5); doc.setTextColor(0); }
    y = Math.min(Math.max(y + 22, 250), 282);
    doc.setLineWidth(0.3); doc.line(12, y, 95, y); doc.line(115, y, 198, y);
    doc.setFontSize(9); doc.setTextColor(80); doc.text("Firma dipendente", 12, y + 4.5); doc.text("Firma titolare", 115, y + 4.5); doc.setTextColor(0);
  });
  const chi = indici.length === 1 ? ` ${(dips[indici[0]]?.nome || "").trim()}` : "";
  const nomeFile = `Presenze${chi} ${MONTHS[month]} ${year}.pdf`.replace(/[^\p{L}\p{N} ._-]/gu, "");
  await condividiPDF(doc, nomeFile);
};
// Sul telefono apre "Condividi" (WhatsApp, email, Drive…); sul PC scarica il file
const condividiPDF = async (doc, nomeFile) => {
  const blob = doc.output("blob");
  const file = new File([blob], nomeFile, { type: "application/pdf" });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: nomeFile.replace(/\.pdf$/, "") });
      return;
    }
  } catch (e) { if (e && e.name === "AbortError") return; } // condivisione annullata dall'utente
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = nomeFile; a.click();
};

const emptyPresenza = () => ({
  entrata:"", uscita:"", entrata2:"", uscita2:"", ore_manuali:"", tipo:"lavoro",
  turno_pranzo:false, turno_cena:false,
  straordinari:"", anticipo:"", nota:"" });
// tipo: lavoro | malattia | permesso | assenza | ferie

const emptyDay = () => ({
  bar:"", risto:"", pos_bar:"",
  tab_venduto:"", tab_pos:"", art_tabacchi:"",
  gratta_venduto:"", gratta_pagati:"",
  lotto_venduto:"", lotto_pagati:"",
  toto:"", virtual:"",
  lis:"", sisal:"", valori:"", servizi:"", lotteria:"",
  dist_prelievo:"", dist_nota:"",
  slot_raccolto:"", slot_refill:"", slot_monete:"", slot_note:"",
  pf_ieri:"", pf_domani:"",
  monete_oggi:"", monete_domani:"",
  debiti_oggi:"", debiti_domani:"",
  arrotondamento:"",
  spese:[],
});
const dbk = () => "debiti_clienti"; // chiave globale debiti clienti

// Categoria di una spesa. "stipendio" = pagamento fatto a un dipendente (tab Personale)
const tipoSpesa = (x) => x?.tipo === "fisso" ? "fisso" : x?.tipo === "stipendio" ? "stipendio" : "merce";
const NOME_TIPO = { merce:"🛒 Merce", fisso:"🏢 Costi fissi", stipendio:"👤 Stipendi" };
// Pagamenti già fatti a un dipendente per le ore di un certo mese.
// Sono spese normali, salvate nel giorno in cui hai pagato, con un riferimento a dipendente e mese.
const pagamentiDip = (all, id, y, m) => {
  const righe = [];
  Object.keys(all).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort().forEach(k => (all[k]?.spese || []).forEach((x, i) => {
    if (x.stip && String(x.stip.id) === String(id) && x.stip.y === y && x.stip.m === m) righe.push({ k, i, cont: n(x.contante), ele: n(x.elettronico) });
  }));
  const cont = righe.reduce((a, r) => a + r.cont, 0), ele = righe.reduce((a, r) => a + r.ele, 0);
  return { righe, cont, ele, tot: cont + ele };
};
const emptySpesa = () => ({ dove:"", tipo:"merce", contante:"", elettronico:"", nota:"" });
const emptyVersamento = () => ({ importo:"", data:"", nota:"" });
const AGGI_LABEL = {
  "BAR_GRATTA E VINCI": "GRATTA E VINCI",
  "TAB_GRATTA E VINCI": "GRATTA E VINCI",
};
const aggiLabel = (v) => AGGI_LABEL[v] || v;
const emptyAggio = () => ({ importo:"", periodo:"" });
const AGGI_BAR_VOCI = ["SISAL","SCOMMESSE","PVR","SLOT","BAR_GRATTA E VINCI"];
const AGGI_TAB_VOCI = ["TABACCHI","TAB_GRATTA E VINCI","LOTTO","LIS","VALORI BOLLATI","SIR","FRANCOBOLLI"];
const emptyAggiMese = () => {
  const obj = {};
  [...AGGI_BAR_VOCI,...AGGI_TAB_VOCI].forEach(v => { obj[v] = [emptyAggio()]; });
  return obj;
};

// ── EXCEL EXPORT (SheetJS) ─────────────────────────────────
const exportExcel = async ({ all, year, month, MONTHS, dim, dk, emptyDay, calcDay, n,
  AGGI_BAR_VOCI, AGGI_TAB_VOCI, aggiLabel, mk, vk, pk, pgk }) => {
  const XLSX = await getXLSX();
  if (!XLSX) return;
  const wb = XLSX.utils.book_new();

  // ── Foglio 1: GIORNALIERO ──
  const days = dim(year, month);
  const headers = [
    "Giorno","Data","Bar","Risto","POS Bar",
    "Tab Venduto","Tab POS","Tab Rimasti",
    "Art.Tabacchi",
    "Gratta Venduto","Gratta Pagati","Gratta Rimasti",
    "Lotto Venduto","Lotto Pagati","Lotto Rimasti",
    "Scommesse","Virtual","Lotteria Natale","LIS","SISAL","Valori","Servizi",
    "Dist. Prelievo",
    "Slot Raccolto","Slot Monete","Slot Refill","Slot Netto",
    "PF Ieri","PF Domani",
    "Monete Oggi","Monete Domani",
    "Debiti Oggi","Debiti Domani",
    "Arrotondamento",
    "Spese Contanti","Spese Elettronico",
    "Movimento","Guadagno"
  ];
  const dayRows = Array.from({ length: days }, (_, i) => {
    const d = i + 1;
    const data = all[dk(year, month, d)] || emptyDay();
    const c = calcConta(data);
    const dateStr = `${String(d).padStart(2,"0")}/${String(month+1).padStart(2,"0")}/${year}`;
    return [
      d, dateStr,
      n(data.bar), n(data.risto), n(data.pos_bar),
      n(data.tab_venduto), n(data.tab_pos), c.tab_rim,
      n(data.art_tabacchi),
      n(data.gratta_venduto), n(data.gratta_pagati), c.gratta_rim,
      n(data.lotto_venduto), n(data.lotto_pagati), c.lotto_rim,
      n(data.toto), n(data.virtual), n(data.lotteria), n(data.lis), n(data.sisal), n(data.valori), n(data.servizi),
      n(data.dist_prelievo),
      n(data.slot_raccolto), n(data.slot_monete), n(data.slot_refill),
      n(data.slot_raccolto) + n(data.slot_monete) - n(data.slot_refill),
      n(data.pf_ieri), n(data.pf_domani),
      n(data.monete_oggi), n(data.monete_domani),
      n(data.debiti_oggi), n(data.debiti_domani),
      n(data.arrotondamento),
      c.spese_cont, c.spese_ele,
      c.movimento, c.guadagno
    ];
  });
  // riga totali
  const totRow = ["TOTALE", ""];
  for (let col = 2; col < headers.length; col++) {
    totRow.push(dayRows.reduce((s, r, i) => s + (isRealDay(all[dk(year, month, i+1)]) && typeof r[col] === "number" ? r[col] : 0), 0));
  }
  const ws1 = XLSX.utils.aoa_to_sheet([headers, ...dayRows, [], totRow]);
  // larghezze colonne
  ws1["!cols"] = headers.map((h, i) => ({ wch: i === 1 ? 12 : i === 0 ? 6 : 11 }));
  XLSX.utils.book_append_sheet(wb, ws1, `${MONTHS[month]} ${year}`);

  // ── Foglio 2: SPESE ──
  const speseHeaders = ["Giorno","Data","Fornitore","Tipo","Contante €","Elettronico €","Nota"];
  const speseRows = [];
  for (let d = 1; d <= days; d++) {
    const data = all[dk(year, month, d)];
    if (!data?.spese?.length) continue;
    const dateStr = `${String(d).padStart(2,"0")}/${String(month+1).padStart(2,"0")}/${year}`;
    data.spese.forEach(sp => {
      speseRows.push([d, dateStr, sp.dove||"", sp.tipo||"", n(sp.contante), n(sp.elettronico), sp.nota||""]);
    });
  }
  const ws2 = XLSX.utils.aoa_to_sheet([speseHeaders, ...speseRows]);
  ws2["!cols"] = [6,12,20,10,12,12,30].map(wch => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws2, "Spese");

  // ── Foglio 3: AGGI ──
  const aggi = all[mk(year, month)] || {};
  const aggiHeaders = ["Voce","Tipo","Periodo","Importo €"];
  const aggiRows = [];
  AGGI_BAR_VOCI.forEach(v => {
    (aggi[v] || []).forEach(a => { if (n(a.importo)) aggiRows.push([aggiLabel(v), "Bar", a.periodo||"", n(a.importo)]); });
  });
  AGGI_TAB_VOCI.forEach(v => {
    (aggi[v] || []).forEach(a => { if (n(a.importo)) aggiRows.push([aggiLabel(v), "Tabacchi", a.periodo||"", n(a.importo)]); });
  });
  const totAggiBar = AGGI_BAR_VOCI.reduce((s,v)=>(aggi[v]||[]).reduce((ss,a)=>ss+n(a.importo),s),0);
  const totAggiTab = AGGI_TAB_VOCI.reduce((s,v)=>(aggi[v]||[]).reduce((ss,a)=>ss+n(a.importo),s),0);
  aggiRows.push([], ["TOTALE BAR","","",totAggiBar], ["TOTALE TABACCHI","","",totAggiTab], ["TOTALE AGGI","","",totAggiBar+totAggiTab]);
  const ws3 = XLSX.utils.aoa_to_sheet([aggiHeaders, ...aggiRows]);
  ws3["!cols"] = [22,12,18,12].map(wch => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws3, "Aggi");

  // ── Foglio 4: VERSAMENTI ──
  const versamenti = all[vk(year, month)] || [];
  const vHeaders = ["#","Importo €","Data","Note"];
  const vRows = versamenti.map((v, i) => [i+1, n(v.importo), v.data||"", v.nota||""]);
  vRows.push([], ["TOTALE",versamenti.reduce((s,v)=>s+n(v.importo),0),"",""]);
  const ws4 = XLSX.utils.aoa_to_sheet([vHeaders, ...vRows]);
  ws4["!cols"] = [4,12,14,30].map(wch => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws4, "Versamenti");

  // ── Foglio 5: PERSONALE ──
  const personale = personaleDelMese(all, year, month);
  const persHeaders = ["Dipendente","Stipendio Base","Ore/Turni Contratto","Ore/Turni Lavorati","Paga Ordinaria","Straordinari","Anticipi","TOTALE DA PAGARE","Pagato Contanti","Pagato Bonifico","Resta da pagare","Data Pagamento"];
  const persRows = (personale.dipendenti || []).map((dip, idx) => {
    const c = pagaMese(dip, idx, personale, year, month), pg = pagamentiDip(all, dipId(dip, idx), year, month);
    const risto = (dip.ruolo || "bar") === "risto";
    return [dip.nome||`Dip.#${idx+1}`, n(dip.stipendio), risto ? n(dip.turni_mensili) : oreContratto(dip.ore_mensili),
      risto ? c.turni : +c.ore.toFixed(2),
      +c.paga.toFixed(2), +c.straordinari.toFixed(2), +c.anticipi.toFixed(2),
      +c.totale.toFixed(2), pg.cont, pg.ele, +(c.totale - pg.tot).toFixed(2), dip.data_pagamento||""];
  });
  const ws5 = XLSX.utils.aoa_to_sheet([persHeaders, ...persRows]);
  ws5["!cols"] = [18,14,16,14,14,14,10,18,14,14,14,16].map(wch => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws5, "Personale");

  // ── Foglio 6: RIEPILOGO MESE ──
  let movMensile = 0, mGuadagno = 0, totSpeseEl = 0;
  for (let d = 1; d <= days; d++) {
    const dd = all[dk(year, month, d)];
    if (!isRealDay(dd)) continue;
    const c = calcConta(dd);
    movMensile += c.movimento; mGuadagno += c.guadagno; totSpeseEl += c.spese_ele;
  }
  const totVersati = versamenti.reduce((s,v)=>s+n(v.importo),0);
  const totStipendi = riepilogoMese(all, year, month).stipendi; // solo quelli pagati, già dentro le spese
  const riepilogoData = [
    ["RIEPILOGO", `${MONTHS[month].toUpperCase()} ${year}`],
    [],
    ["Movimento mese (contante)", movMensile],
    ["Guadagno mese (bar+risto+art.tab−spese)", mGuadagno],
    [],
    ["Aggi Bar", totAggiBar],
    ["Aggi Tabacchi", totAggiTab],
    ["Totale Aggi", totAggiBar + totAggiTab],
    [],
    ["Guadagno + Aggi", mGuadagno + totAggiBar + totAggiTab],
    [],
    ["Versato in banca/cassa", totVersati],
    ["Spese elettroniche del mese", totSpeseEl],
    [],
    ["di cui stipendi pagati (già tolti dal guadagno)", totStipendi],
    [],
    ["UTILE DEL MESE (guadagno+aggi)", mGuadagno + totAggiBar + totAggiTab],
  ];
  const ws6 = XLSX.utils.aoa_to_sheet(riepilogoData);
  ws6["!cols"] = [{ wch: 30 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, ws6, "Riepilogo Mese");

  // download
  XLSX.writeFile(wb, `CassaPro_${MONTHS[month]}_${year}.xlsx`);
};

// Export Excel anno intero — un foglio per mese + foglio riepilogo annuale
const exportExcelAnno = async (year, all, MONTHS, dim, dk, vk, mk, pk, AGGI_BAR_VOCI, AGGI_TAB_VOCI, aggiLabel, calcDay, n, eur) => {
  const XLSX = await getXLSX();
  if (!XLSX) return;
  const wb = XLSX.utils.book_new();

  // Foglio riepilogo annuale
  const riepRows = [["Mese","Movimento","Guadagno","Aggi","Guad+Aggi","Versato","Spese Tot","Merce Cont","Fissi Cont","Merce Ele","Fissi Ele","Stipendi Cont","Stipendi Bonifico"]];
  let totMov=0,totGuad=0,totAggi=0,totVers=0,totSp=0;

  MONTHS.forEach((mName, mi) => {
    const mDays = dim(year, mi);
    let mov=0,guad=0,versato=0,aggiTot=0,spTot=0,spMerceCont=0,spFissoCont=0,spMerceEle=0,spFissoEle=0,spStipCont=0,spStipEle=0;
    for (let d=1; d<=mDays; d++) {
      const dd = all[dk(year,mi,d)];
      if (!isRealDay(dd)) continue; // come nell'app: niente giorni con solo PF precompilato
      const c = calcConta(dd);
      mov+=c.movimento; guad+=c.guadagno; spTot+=c.spese_tot;
      (dd.spese||[]).forEach(s=>{
        const tipo=tipoSpesa(s);
        if(tipo==="stipendio"){spStipCont+=n(s.contante);spStipEle+=n(s.elettronico);}
        else if(tipo==="merce"){spMerceCont+=n(s.contante);spMerceEle+=n(s.elettronico);}
        else{spFissoCont+=n(s.contante);spFissoEle+=n(s.elettronico);}
      });
    }
    const vers = all[vk(year,mi)]||[];
    versato = vers.reduce((s,v)=>s+n(v.importo),0);
    const aggi = all[mk(year,mi)]||{};
    aggiTot = [...AGGI_BAR_VOCI,...AGGI_TAB_VOCI].reduce((s,v)=>(aggi[v]||[]).reduce((ss,a)=>ss+n(a.importo),s),0);
    totMov+=mov; totGuad+=guad; totAggi+=aggiTot; totVers+=versato; totSp+=spTot;
    riepRows.push([mName,mov,guad,aggiTot,guad+aggiTot,versato,spTot,spMerceCont,spFissoCont,spMerceEle,spFissoEle,spStipCont,spStipEle]);

    // Foglio per ogni mese con dati
    if (mov!==0||guad!==0) {
      const rows=[["G","Bar","Risto","Tab.Rim","Gratta","Lotto","Slot","Mov.","Guad.","SpCont","SpEle"]];
      for(let d=1;d<=mDays;d++){
        const dd=all[dk(year,mi,d)];
        if(!isRealDay(dd)) continue;
        const c=calcConta(dd);
        rows.push([d,n(dd.bar),n(dd.risto),c.tab_rim,c.gratta_rim,c.lotto_rim,n(dd.slot_raccolto),c.movimento,c.guadagno,c.spese_cont,c.spese_ele]);
      }
      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws["!cols"] = rows[0].map(()=>({wch:10}));
      XLSX.utils.book_append_sheet(wb, ws, mName.slice(0,3)+year);
    }
  });

  riepRows.push(["TOTALE",totMov,totGuad,totAggi,totGuad+totAggi,totVers,totSp,"","","",""]);
  const wsR = XLSX.utils.aoa_to_sheet(riepRows);
  wsR["!cols"] = riepRows[0].map(()=>({wch:14}));
  XLSX.utils.book_append_sheet(wb, wsR, `Riepilogo ${year}`);

  XLSX.writeFile(wb, `CassaPro_Anno_${year}.xlsx`);
};

const TIPO_IT    = { lavoro:"Lavoro", malattia:"Malattia", permesso:"Permesso", assenza:"Assenza", ferie:"Ferie" };
const TIPO_COLOR = { lavoro:"#4ade80", malattia:"#f87171", permesso:"#fbbf24", assenza:"#f87171", ferie:"#60a5fa" };

function calcDay(t) {
  if (!t) return { tab_rim:0,gratta_rim:0,lotto_rim:0,spese_cont:0,spese_ele:0,spese_tot:0,pf_diff:0,monete_diff:0,debiti_diff:0,movimento:0,guadagno:0,pos_bar:0 };
  const tab_rim    = n(t.tab_venduto) - n(t.tab_pos);
  const gratta_rim = n(t.gratta_venduto) - n(t.gratta_pagati);
  const lotto_rim  = n(t.lotto_venduto) - n(t.lotto_pagati);
  const spese_cont = (t.spese||[]).reduce((s,x)=>s+n(x.contante),0);
  const spese_ele  = (t.spese||[]).reduce((s,x)=>s+n(x.elettronico),0);
  const spese_tot  = spese_cont + spese_ele;
  const pf_diff    = n(t.pf_ieri) - n(t.pf_domani);   // PF ieri aggiunge, PF domani toglie
  const monete_diff  = n(t.monete_oggi) - n(t.monete_domani);
  const debiti_diff  = n(t.debiti_oggi) - n(t.debiti_domani);
  const pos_bar    = n(t.pos_bar);
  // Movimento: contanti fisici reali
  // Bar+risto già comprensivi di POS → sottraiamo pos_bar (non è contante)
  const movimento =
    n(t.bar) + n(t.risto) - pos_bar
    + tab_rim + gratta_rim + lotto_rim
    + n(t.art_tabacchi) + n(t.toto) + n(t.virtual) + n(t.lotteria) + n(t.lis) + n(t.sisal) + n(t.valori) + n(t.servizi)
    + n(t.dist_prelievo)
    + n(t.slot_raccolto) + n(t.slot_monete) - n(t.slot_refill)
    + pf_diff + monete_diff + debiti_diff
    - spese_cont
    + n(t.arrotondamento);
  // Guadagno: solo ricavi propri dell'attività (bar, risto, articoli tabacchi)
  // Giochi (incl. Lotteria Natale), servizi e distributore sono solo transito — entrano nel movimento ma non nel guadagno
  const guadagno = n(t.bar) + n(t.risto) + n(t.art_tabacchi) - spese_cont - spese_ele;
  return { tab_rim, gratta_rim, lotto_rim, spese_cont, spese_ele, spese_tot, pf_diff, monete_diff, debiti_diff, movimento, guadagno, pos_bar };
}

// Importo compatto per le tabelle strette del telefono: 1.250,5 → "1.250,50", 0 → "—"
const num = (v) => { const x = n(v); return x === 0 ? "—" : x.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" }); };

// Numero di versione mostrato in fondo alla pagina: cambialo a ogni aggiornamento
const APP_VERSION = "01.01.2027 — stipendi pagati";

// Un giorno conta nei totali solo se ha almeno un incasso inserito.
// I giorni che contengono solo PF/Monete/Debiti precompilati dal giorno prima NON contano.
const isIncassoDay = (d) => !!d && [
  "bar","risto","tab_venduto","art_tabacchi","gratta_venduto","lotto_venduto",
  "toto","virtual","lotteria","lis","sisal","valori","servizi",
  "slot_raccolto","slot_monete","dist_prelievo",
  "pos_bar","tab_pos","gratta_pagati","lotto_pagati","slot_refill","arrotondamento",
].some(k => n(d[k]) !== 0);
// Giorno con almeno una spesa (contanti o elettronica)
const hasSpese = (d) => !!d && (d.spese||[]).some(x => n(x.contante) !== 0 || n(x.elettronico) !== 0);
// Il giorno entra nei totali se ha incassi OPPURE spese
// (prima le spese segnate in un giorno senza incassi, es. affitto col bonifico, venivano ignorate nel mese)
const isRealDay = (d) => isIncassoDay(d) || hasSpese(d);
// Valori del giorno per i totali: in un giorno con sole spese contano solo le spese
// (niente PF/monete/debiti precompilati dal giorno prima)
const calcConta = (d) => {
  const c = calcDay(d);
  if (isIncassoDay(d)) return c;
  return { ...c, movimento: -c.spese_cont, guadagno: -c.spese_cont - c.spese_ele, pos_bar: 0 };
};

// ── RIEPILOGO DI UN MESE: stessi calcoli che vedi nell'app ───
const cassaInizioMese = (all, y, m) => {
  const cfg = all.cassa_config || {};
  const start = /^\d{4}-\d{2}$/.test(cfg.start || "") ? cfg.start : "";
  const mk2 = (yy, mm) => `${yy}-${String(mm + 1).padStart(2, "0")}`;
  const cur = mk2(y, m);
  const inRange = (yy, mm) => { const k = mk2(yy, mm); return k < cur && (!start || k >= start); };
  let r = (!start || start <= cur) ? n(cfg.iniziale) : 0;
  Object.keys(all).forEach(k => {
    const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k);
    if (md) { if (inRange(+md[1], +md[2] - 1) && isRealDay(all[k])) r += calcConta(all[k]).movimento; return; }
    const mv = /^versamenti_(\d{4})_(\d{1,2})$/.exec(k);
    if (mv && inRange(+mv[1], +mv[2]) && Array.isArray(all[k])) r -= all[k].reduce((s, v) => s + n(v.importo), 0);
  });
  return r;
};
const riepilogoMese = (all, y, m) => {
  const giorni = [], spese = [];
  const t = { bar:0, pos:0, risto:0, art:0, spese:0, speseCont:0, speseEle:0, merce:0, fisso:0, stipendio:0, mov:0, guad:0, aperti:0 };
  for (let d = 1; d <= dim(y, m); d++) {
    const dd = all[dk(y, m, d)];
    if (!isRealDay(dd)) continue;
    const c = calcConta(dd), inc = isIncassoDay(dd);
    const g = { d, bar: inc ? n(dd.bar) : 0, pos: inc ? n(dd.pos_bar) : 0, risto: inc ? n(dd.risto) : 0, art: inc ? n(dd.art_tabacchi) : 0,
      spese: c.spese_tot, mov: c.movimento, guad: c.guadagno };
    giorni.push(g);
    t.bar += g.bar; t.pos += g.pos; t.risto += g.risto; t.art += g.art; t.spese += g.spese; t.mov += g.mov; t.guad += g.guad;
    t.speseCont += c.spese_cont; t.speseEle += c.spese_ele; if (inc) t.aperti++;
    (dd.spese || []).forEach(x => {
      const imp = n(x.contante) + n(x.elettronico); if (!imp) return;
      const tipo = tipoSpesa(x); t[tipo] += imp;
      spese.push({ d, dove: x.dove || "", tipo, cont: n(x.contante), ele: n(x.elettronico), nota: x.nota || "" });
    });
  }
  const aggiM = all[mk(y, m)] || {};
  const aggiRighe = [];
  let aggiBar = 0, aggiTab = 0;
  [...AGGI_BAR_VOCI.map(v => ["Bar", v]), ...AGGI_TAB_VOCI.map(v => ["Tabacchi", v])].forEach(([gr, v]) => {
    (aggiM[v] || []).forEach(a => { const imp = n(a.importo); if (!imp) return;
      if (gr === "Bar") aggiBar += imp; else aggiTab += imp;
      aggiRighe.push({ gruppo: gr, voce: aggiLabel(v), periodo: a.periodo || "", imp }); });
  });
  const pers = personaleDelMese(all, y, m);
  const persRighe = (pers.dipendenti || []).map((dip, i) => ({ nome: dip.nome || `Dipendente ${i + 1}`, risto: (dip.ruolo || "bar") === "risto", c: pagaMese(dip, i, pers, y, m), pg: pagamentiDip(all, dipId(dip, i), y, m) }));
  const stipendi = t.stipendio; // solo quelli pagati davvero: sono già dentro le spese e quindi nel guadagno
  const versRighe = (all[vk(y, m)] || []).filter(v => n(v.importo)).map(v => ({ data: v.data || "", nota: v.nota || "", imp: n(v.importo) }));
  const versato = versRighe.reduce((s, v) => s + v.imp, 0);
  const residuo = cassaInizioMese(all, y, m);
  const incassi = t.bar + t.risto + t.art;
  const migliore = giorni.reduce((b, g) => (g.bar > (b?.bar || 0) ? g : b), null);
  return { y, m, giorni, spese, t, incassi, aggiRighe, aggiBar, aggiTab, aggi: aggiBar + aggiTab, persRighe, stipendi,
    utile: t.guad + aggiBar + aggiTab, versRighe, versato, residuo, cassaFine: residuo + t.mov - versato, migliore };
};
// importi per il PDF (i font standard del PDF non hanno il segno "−")
const pe = (v) => { const x = n(v); if (!x) return "-"; return (x < 0 ? "-" : "") + Math.abs(x).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" }); };
const peEur = (v) => { const x = n(v); return (x < 0 ? "-€ " : "€ ") + Math.abs(x).toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: "always" }); };
const pdfTesta = (doc, titolo, larg) => {
  doc.setFont("helvetica", "bold"); doc.setFontSize(9); doc.setTextColor(80);
  doc.text(pdfTxt(titolo), 12, 12); doc.text(NOME_LOCALE, larg - 12, 12, { align: "right" });
  doc.setDrawColor(0); doc.setLineWidth(0.5); doc.line(12, 14, larg - 12, 14); doc.setTextColor(0);
};
const stileTab = { font: "helvetica", fontSize: 8, cellPadding: 1.2, lineColor: 160, lineWidth: 0.1, textColor: 0 };
const testaTab = { fillColor: [230, 230, 230], textColor: 0, fontStyle: "bold", fontSize: 7.5 };
const piedeTab = { fillColor: [230, 230, 230], textColor: 0, fontStyle: "bold" };
const allineaPiede = (c) => { if (c.section === "foot" && c.column.index > 0) c.cell.styles.halign = "right"; };
// tabella "voce / importo" con righe evidenziate per i risultati
const tabConto = (doc, titolo, righe, x, y, larg) => {
  doc.autoTable({
    head: [[titolo, ""]], body: righe.map(r => [pdfTxt(r[0]), r[1]]), startY: y, margin: { left: x }, tableWidth: larg, theme: "grid",
    styles: { ...stileTab, fontSize: 8.5 }, headStyles: { ...testaTab, fontSize: 8.5 }, columnStyles: { 1: { halign: "right", cellWidth: 30 } },
    didParseCell: (c) => { if (c.section === "body" && righe[c.row.index]?.[2]) { c.cell.styles.fontStyle = "bold"; c.cell.styles.fillColor = [240, 240, 240]; } },
  });
  return doc.lastAutoTable.finalY;
};

const pdfRiepilogoMese = async (all, y, m) => {
  let jsPDF; try { jsPDF = await loadPDF(); } catch { alert("Impossibile creare il PDF: controlla la connessione e riprova."); return; }
  const R = riepilogoMese(all, y, m);
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const titolo = `RIEPILOGO MENSILE - ${MONTHS[m].toUpperCase()} ${y}`;
  pdfTesta(doc, titolo, 210);
  // Conto del mese (sinistra) e cassa + dati (destra)
  const yConto = tabConto(doc, "Conto del mese", [
    ["Bar (POS compreso)", peEur(R.t.bar)], ["   di cui POS", peEur(R.t.pos)],
    ...(R.t.risto ? [["Ristorante", peEur(R.t.risto)]] : []), ...(R.t.art ? [["Articoli tabacchi", peEur(R.t.art)]] : []),
    ["= Totale incassi", peEur(R.incassi), 1],
    ["- Spese merce", peEur(-R.t.merce)], ["- Costi fissi", peEur(-R.t.fisso)], ["- Stipendi pagati", peEur(-R.stipendi)],
    ["= GUADAGNO NETTO", peEur(R.t.guad), 1],
    ["+ Aggi bar", peEur(R.aggiBar)], ["+ Aggi tabacchi", peEur(R.aggiTab)],
    ["= UTILE DEL MESE", peEur(R.utile), 1],
  ], 12, 18, 100);
  const yCassa = tabConto(doc, "Cassa contante", [
    ["Residuo mese precedente", peEur(R.residuo)], ["+ Movimento del mese", peEur(R.t.mov)],
    ["- Versamenti", peEur(-R.versato)], ["= Cassa a fine mese", peEur(R.cassaFine), 1],
  ], 117, 18, 81);
  tabConto(doc, "Dati del mese", [
    ["Giorni aperti", String(R.t.aperti)],
    ["Media incasso bar al giorno", peEur(R.t.aperti ? R.t.bar / R.t.aperti : 0)],
    ...(R.migliore ? [[`Giorno migliore (${R.migliore.d} ${MONTHS[m].slice(0,3).toLowerCase()})`, peEur(R.migliore.bar)]] : []),
    ["Spese in contanti", peEur(R.t.speseCont)], ["Spese elettroniche", peEur(R.t.speseEle)],
  ], 117, yCassa + 4, 81);
  // Giorno per giorno
  const conRisto = R.t.risto !== 0, conArt = R.t.art !== 0;
  const head = ["Giorno", "Bar", "POS", "Contanti bar", ...(conRisto ? ["Risto"] : []), ...(conArt ? ["Art. tab."] : []), "Spese", "Movimento", "Guadagno"];
  const body = R.giorni.map(g => {
    const wd = new Date(y, m, g.d).toLocaleDateString("it-IT", { weekday: "short" });
    return [`${wd} ${g.d}`, pe(g.bar), pe(g.pos), pe(g.bar - g.pos), ...(conRisto ? [pe(g.risto)] : []), ...(conArt ? [pe(g.art)] : []), pe(g.spese), pe(g.mov), pe(g.guad)];
  });
  const foot = ["TOTALE", pe(R.t.bar), pe(R.t.pos), pe(R.t.bar - R.t.pos), ...(conRisto ? [pe(R.t.risto)] : []), ...(conArt ? [pe(R.t.art)] : []), pe(R.t.spese), pe(R.t.mov), pe(R.t.guad)];
  const dx = {}; for (let i = 1; i < head.length; i++) dx[i] = { halign: "right" };
  doc.setFont("helvetica", "bold"); doc.setFontSize(10);
  let yy = Math.max(yConto, doc.lastAutoTable.finalY) + 7;
  doc.text("Incassi giorno per giorno", 12, yy);
  doc.autoTable({ head: [head], body, foot: [foot], startY: yy + 2, margin: { left: 12, right: 12, top: 18 }, theme: "grid",
    styles: stileTab, headStyles: testaTab, footStyles: piedeTab, columnStyles: dx, showFoot: "lastPage",
    didParseCell: allineaPiede, didDrawPage: () => pdfTesta(doc, titolo, 210) });
  // Dettagli
  const sezione = (nome, h, b, f, col) => {
    if (!b.length) return;
    let y0 = doc.lastAutoTable.finalY + 8;
    if (y0 > 265) { doc.addPage(); pdfTesta(doc, titolo, 210); y0 = 22; }
    doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.text(nome, 12, y0);
    doc.autoTable({ head: [h], body: b, foot: f ? [f] : undefined, startY: y0 + 2, margin: { left: 12, right: 12, top: 18 }, theme: "grid",
      styles: stileTab, headStyles: testaTab, footStyles: piedeTab, columnStyles: col || {}, showFoot: "lastPage",
      didParseCell: (c) => { if (c.section === "foot" && (col || {})[c.column.index]?.halign === "right") c.cell.styles.halign = "right"; },
      didDrawPage: () => pdfTesta(doc, titolo, 210) });
  };
  sezione("Spese", ["Giorno", "Fornitore", "Tipo", "Contanti", "Elettronico", "Note"],
    R.spese.map(x => [String(x.d), pdfTxt(x.dove), { fisso:"Costo fisso", stipendio:"Stipendio", merce:"Merce" }[x.tipo], pe(x.cont), pe(x.ele), pdfTxt(x.nota)]),
    ["", "TOTALE", "", pe(R.t.speseCont), pe(R.t.speseEle), ""], { 3: { halign: "right" }, 4: { halign: "right" } });
  sezione("Aggi", ["Gruppo", "Voce", "Periodo", "Importo"],
    R.aggiRighe.map(a => [a.gruppo, pdfTxt(a.voce), pdfTxt(a.periodo), pe(a.imp)]),
    ["", "TOTALE", "", pe(R.aggi)], { 3: { halign: "right" } });
  sezione("Personale", ["Dipendente", "Ore / turni", "Paga ordinaria", "Straord.", "Anticipi", "Maturato", "Pagato cont.", "Pagato bon.", "Resta"],
    R.persRighe.map(r => [pdfTxt(r.nome), r.risto ? `${r.c.turni} turni` : fmtOre(r.c.ore), pe(r.c.paga), pe(r.c.straordinari), pe(r.c.anticipi), pe(r.c.totale), pe(r.pg.cont), pe(r.pg.ele), pe(Math.round((r.c.totale - r.pg.tot) * 100) / 100)]),
    ["TOTALE", "", pe(R.persRighe.reduce((s,r)=>s+r.c.paga,0)), pe(R.persRighe.reduce((s,r)=>s+r.c.straordinari,0)), pe(R.persRighe.reduce((s,r)=>s+r.c.anticipi,0)), pe(R.persRighe.reduce((s,r)=>s+r.c.totale,0)), pe(R.persRighe.reduce((s,r)=>s+r.pg.cont,0)), pe(R.persRighe.reduce((s,r)=>s+r.pg.ele,0)), pe(Math.round(R.persRighe.reduce((s,r)=>s+r.c.totale-r.pg.tot,0)*100)/100)],
    { 6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } });
  sezione("Versamenti", ["Data", "Note", "Importo"], R.versRighe.map(v => [pdfTxt(v.data), pdfTxt(v.nota), pe(v.imp)]),
    ["", "TOTALE", pe(R.versato)], { 2: { halign: "right" } });
  const pagine = doc.getNumberOfPages();
  for (let i = 1; i <= pagine; i++) { doc.setPage(i); doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(120);
    doc.text(`Pagina ${i} di ${pagine} - generato il ${new Date().toLocaleDateString("it-IT")}`, 198, 291, { align: "right" }); }
  await condividiPDF(doc, `Riepilogo ${MONTHS[m]} ${y}.pdf`);
};

// PDF breve da condividere: solo i guadagni giorno per giorno.
// Niente elenco spese, stipendi, versamenti o cassa: delle spese c'è solo il totale del giorno.
const pdfGuadagniMese = async (all, y, m) => {
  let jsPDF; try { jsPDF = await loadPDF(); } catch { alert("Impossibile creare il PDF: controlla la connessione e riprova."); return; }
  const R = riepilogoMese(all, y, m);
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const titolo = `GUADAGNI GIORNALIERI - ${MONTHS[m].toUpperCase()} ${y}`;
  const conRisto = R.t.risto !== 0, conArt = R.t.art !== 0;
  const riga = (nome, g) => [nome, pe(g.bar), ...(conRisto ? [pe(g.risto)] : []), ...(conArt ? [pe(g.art)] : []), pe(g.bar + g.risto + g.art), pe(g.spese), pe(g.guad)];
  const head = ["Giorno", "Bar", ...(conRisto ? ["Ristorante"] : []), ...(conArt ? ["Art. tabacchi"] : []), "Totale incassi", "Totale spese", "Guadagno"];
  const dx = {}; for (let i = 1; i < head.length; i++) dx[i] = { halign: "right" };
  dx[head.length - 1] = { halign: "right", fontStyle: "bold" };
  doc.autoTable({ head: [head], foot: [riga("TOTALE", R.t)],
    body: R.giorni.map(g => riga(`${new Date(y, m, g.d).toLocaleDateString("it-IT", { weekday: "short" })} ${g.d}`, g)),
    startY: 18, margin: { left: 12, right: 12, top: 18 }, theme: "grid", styles: { ...stileTab, fontSize: 9 }, headStyles: { ...testaTab, fontSize: 8.5 },
    footStyles: { ...piedeTab, fontSize: 9.5 }, columnStyles: dx, showFoot: "lastPage",
    didParseCell: (c) => { allineaPiede(c); if (c.section === "head" && c.column.index > 0) c.cell.styles.halign = "right"; }, didDrawPage: () => pdfTesta(doc, titolo, 210) });
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(120);
  doc.text(`Generato il ${new Date().toLocaleDateString("it-IT")}`, 198, 291, { align: "right" });
  await condividiPDF(doc, `Guadagni ${MONTHS[m]} ${y}.pdf`);
};

const pdfRiepilogoAnno = async (all, y) => {
  let jsPDF; try { jsPDF = await loadPDF(); } catch { alert("Impossibile creare il PDF: controlla la connessione e riprova."); return; }
  const mesi = MONTHS.map((_, m) => riepilogoMese(all, y, m));
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "landscape" });
  const titolo = `RIEPILOGO ANNUALE ${y}`;
  pdfTesta(doc, titolo, 297);
  const T = mesi.reduce((a, R) => { a.bar += R.t.bar; a.pos += R.t.pos; a.risto += R.t.risto; a.art += R.t.art; a.inc += R.incassi; a.spese += R.t.spese;
    a.merce += R.t.merce; a.fisso += R.t.fisso; a.guad += R.t.guad; a.aggi += R.aggi; a.stip += R.stipendi; a.utile += R.utile; a.mov += R.t.mov; a.vers += R.versato; a.aperti += R.t.aperti; return a; },
    { bar:0, pos:0, risto:0, art:0, inc:0, spese:0, merce:0, fisso:0, guad:0, aggi:0, stip:0, utile:0, mov:0, vers:0, aperti:0 });
  const head = ["Mese", "Giorni", "Bar", "di cui POS", "Risto", "Art. tab.", "Tot. incassi", "Tot. spese", "di cui stipendi", "Guadagno netto", "Aggi", "Utile", "Movimento", "Versato"];
  const body = mesi.map((R, m) => [MONTHS[m], R.t.aperti ? String(R.t.aperti) : "-", pe(R.t.bar), pe(R.t.pos), pe(R.t.risto), pe(R.t.art), pe(R.incassi), pe(R.t.spese), pe(R.stipendi), pe(R.t.guad), pe(R.aggi), pe(R.utile), pe(R.t.mov), pe(R.versato)]);
  const foot = ["TOTALE", String(T.aperti), pe(T.bar), pe(T.pos), pe(T.risto), pe(T.art), pe(T.inc), pe(T.spese), pe(T.stip), pe(T.guad), pe(T.aggi), pe(T.utile), pe(T.mov), pe(T.vers)];
  const dx = {}; for (let i = 1; i < head.length; i++) dx[i] = { halign: "right" };
  dx[9] = { halign: "right", fontStyle: "bold" }; dx[11] = { halign: "right", fontStyle: "bold" };
  doc.autoTable({ head: [head], body, foot: [foot], startY: 18, margin: { left: 12, right: 12 }, theme: "grid",
    styles: { ...stileTab, fontSize: 8 }, headStyles: testaTab, footStyles: piedeTab, columnStyles: dx, didParseCell: allineaPiede });
  const y0 = doc.lastAutoTable.finalY + 6;
  tabConto(doc, `Conto dell'anno ${y}`, [
    ["Totale incassi (bar + ristorante + art. tabacchi)", peEur(T.inc), 0], ["   di cui POS bar", peEur(T.pos)],
    ["- Spese merce", peEur(-T.merce)], ["- Costi fissi", peEur(-T.fisso)], ["- Stipendi pagati", peEur(-T.stip)], ["= GUADAGNO NETTO", peEur(T.guad), 1],
    ["+ Aggi", peEur(T.aggi)], ["= UTILE DELL'ANNO", peEur(T.utile), 1],
  ], 12, y0, 130);
  const mesiAperti = mesi.filter(R => R.t.aperti > 0);
  const miglior = mesiAperti.reduce((b, R) => (R.utile > (b?.utile ?? -Infinity) ? R : b), null);
  tabConto(doc, "Dati dell'anno", [
    ["Giorni aperti", String(T.aperti)], ["Media incasso bar al giorno", peEur(T.aperti ? T.bar / T.aperti : 0)],
    ["Media utile al mese (mesi con dati)", peEur(mesiAperti.length ? T.utile / mesiAperti.length : 0)],
    ...(miglior ? [[`Mese migliore (${MONTHS[miglior.m]})`, peEur(miglior.utile)]] : []),
    ["Cassa a fine anno", peEur(mesi[11].cassaFine), 1],
  ], 150, y0, 135);
  doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.setTextColor(120);
  doc.text(`Generato il ${new Date().toLocaleDateString("it-IT")} - stessi calcoli dell'app Cassa Pro`, 285, 203, { align: "right" });
  await condividiPDF(doc, `Riepilogo anno ${y}.pdf`);
};

// Carica SheetJS (libreria Excel) solo quando serve — prima non veniva mai caricata
const loadXLSX = () => {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
    s.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error("XLSX"));
    s.onerror = () => reject(new Error("XLSX"));
    document.head.appendChild(s);
  });
};
const getXLSX = async () => {
  try { return await loadXLSX(); }
  catch { alert("Impossibile caricare il modulo Excel. Controlla la connessione e riprova."); return null; }
};

// UI atoms
const Lbl = ({c}) => <div title={typeof c==="string"?c:undefined} style={{fontSize:11.5,color:"var(--cp-text2)",fontWeight:800,textTransform:"uppercase",letterSpacing:.3,marginBottom:3,lineHeight:1.2,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{c}</div>;
const normTime = (t) => fmtOra(t);
const normDec  = (v) => normImporto(v);
const Inp = ({val,set,type="number",ph,isTime=false}) => {
  const ref = useRef(null);
  const isNum = type==="number" && !isTime;
  const str = val==null ? "" : String(val);
  // Pulsante "+": aggiunge un secondo importo alla stessa casella (es. conteggio di mezzogiorno + sera)
  const aggiungi = (e) => {
    e.preventDefault();
    const base = str.trim();
    if (base && !/[-+]$/.test(base)) set(base + "+");
    setTimeout(() => { const el = ref.current; if (el) { el.focus(); const l = el.value.length; el.setSelectionRange(l, l); } }, 0);
  };
  return (
    <div>
     <div style={{position:"relative"}}>
      <input ref={ref} type="text"
        inputMode={isNum?"decimal":isTime?"numeric":"text"}
        value={str} onChange={e=>set(e.target.value)}
        onBlur={isTime
          ? (e=>{ const v=normTime(e.target.value); if(v!==e.target.value) set(v); })
          : isNum
            ? (e=>{ const v=normDec(e.target.value).replace(/\s/g,"").replace(/[-+]+$/,""); if(v!==e.target.value) set(v); })
            : undefined}
        placeholder={ph}
        style={{width:"100%",background:"var(--cp-inp)",color:"var(--cp-text)",border:"1px solid var(--cp-border)",borderRadius:8,
          padding: isNum ? "8px 36px 8px 10px" : "8px 10px",fontSize:16,fontWeight:700,boxSizing:"border-box",fontFamily:"inherit"}}/>
      {isNum && (
        <button type="button" tabIndex={-1} onMouseDown={e=>e.preventDefault()} onClick={aggiungi}
          title="Aggiungi un altro importo" aria-label="Aggiungi un altro importo"
          style={{position:"absolute",right:3,top:3,bottom:3,width:30,border:"none",borderRadius:6,
            background:"var(--cp-bg4)",color:"#60a5fa",fontSize:20,fontWeight:800,lineHeight:1,cursor:"pointer",fontFamily:"inherit"}}>+</button>
      )}
     </div>
      {isNum && isSomma(str) && (
        <div style={{fontSize:12.5,color:"#4ade80",fontWeight:800,marginTop:2}}>= {eur(n(str))}</div>
      )}
    </div>
  );
};
const Calc = ({label,val,color}) => (
  <div style={{flex:"1 1 90px"}}>
    <Lbl c={label}/>
    <div style={{background:"var(--cp-inp)",border:`1px solid ${color||"var(--cp-border2)"}`,borderRadius:8,padding:"8px 10px",fontSize:16,fontWeight:800,color:color||"#60a5fa",fontVariantNumeric:"tabular-nums",whiteSpace:"nowrap"}}>{eur(val)}</div>
  </div>
);
const Fld = ({label,val,set,flex="1 1 90px",type="number",isTime=false}) => (
  <div style={{flex}}><Lbl c={label}/><Inp val={val} set={set} type={type} isTime={isTime}/></div>
);
const Row = ({children,mb=8}) => <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:mb}}>{children}</div>;
const Block = ({title,accent,children}) => (
  <div style={{background:"var(--cp-bg3)",borderRadius:12,borderLeft:`4px solid ${accent}`,
    border:`1px solid var(--cp-border)`,borderLeftWidth:4,borderLeftColor:accent,
    padding:"10px 10px 4px",marginBottom:8}}>
    <div style={{fontSize:13,fontWeight:900,color:accent,letterSpacing:.8,textTransform:"uppercase",marginBottom:8}}>{title}</div>
    {children}
  </div>
);
const Stat = ({label,val,accent,big}) => (
  <div style={{background:"var(--cp-bg3)",borderRadius:10,borderTop:`3px solid ${accent}`,padding:"8px 10px",flex:"1 1 130px"}}>
    <div style={{fontSize:11.5,color:"var(--cp-text2)",fontWeight:800,textTransform:"uppercase",letterSpacing:.3,marginBottom:3}}>{label}</div>
    <div style={{fontSize:big?21:16,fontWeight:900,color:accent,fontVariantNumeric:"tabular-nums",whiteSpace:"nowrap"}}>{val}</div>
  </div>
);
const RRow = ({label,val,color,bold}) => (
  <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:10,padding:"5px 0",borderBottom:"1px solid var(--cp-bg4)",fontSize:bold?15:13.5,fontWeight:bold?900:600}}>
    <span style={{color:bold?"var(--cp-text)":"var(--cp-text2)"}}>{label}</span>
    <span style={{color:color||"var(--cp-text)",fontWeight:700,fontVariantNumeric:"tabular-nums",whiteSpace:"nowrap"}}>{val}</span>
  </div>
);

const TABS = [
  {id:"incassi",label:"💰 Incassi"},
  {id:"giochi",label:"🎰 Giochi"},
  {id:"slot",label:"🕹️ Slot"},
  {id:"cassa",label:"🏦 Cassa"},
  {id:"spese",label:"📋 Spese"},
  {id:"versamenti",label:"🏛️ Versamenti"},
  {id:"aggi",label:"📑 Aggi"},
  {id:"personale",label:"👥 Personale"},
  {id:"pagamenti",label:"💳 Pagamenti"},
  {id:"annuale",label:"📅 Annuale"},
  {id:"riepilogo",label:"📊 Totali"},
];

// Campi opzionali — possono essere disattivati dalle impostazioni
const OPTIONAL_FIELDS = [
  {id:"gratta",   label:"Gratta e Vinci", tab:"giochi"},
  {id:"lotto",    label:"Lotto",          tab:"giochi"},
  {id:"virtual",  label:"Virtual",        tab:"giochi"},
  {id:"lotteria", label:"Lotteria Natale", tab:"giochi"},
  {id:"lis",      label:"LIS",            tab:"giochi"},
  {id:"sisal",    label:"SISAL",          tab:"giochi"},
  {id:"valori",   label:"Valori Bollati", tab:"giochi"},
  {id:"servizi",  label:"Servizi",        tab:"giochi"},
  {id:"toto",     label:"Scommesse",      tab:"giochi"},
  {id:"dist",     label:"Distributore",   tab:"incassi"},
  {id:"pos_bar",  label:"POS Bar",        tab:"incassi"},
  {id:"risto",    label:"Ristorante",     tab:"incassi"},
];

// Tab opzionali — incassi e riepilogo non si possono nascondere
const OPTIONAL_TABS = ["giochi","slot","cassa","spese","versamenti","aggi","personale","pagamenti","annuale"];

const SETTINGS_KEY = "cassapro_settings_v1";
const loadSettings = () => {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)||"{}"); } catch { return {}; }
};
const saveSettings = (s) => localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));

// ── VISTA DIPENDENTE ───────────────────────────────────────
// dipIdx = indice del dipendente già autenticato (non può cambiare)
function DipendentView({ all, year, month, day, setYear, setMonth, setDay,
  personale, onSave, onLock, MONTHS, dim, dk, dipIdx }) {

  const [flash, setFlash] = useState(false);
  const days = dim(year, month);

  const now = new Date();
  const todayY = now.getFullYear();
  const todayM = now.getMonth();
  const todayD = now.getDate();
  const isToday = year===todayY && month===todayM && day===todayD;
  const isPast  = new Date(year,month,day) < new Date(todayY,todayM,todayD);

  const save = (updated) => { onSave(updated); setFlash(true); setTimeout(()=>setFlash(false),1200); };
  const presKey = (idx, d) => { const id = dipId((personale.dipendenti||[])[idx], idx); return `${id}_${year}_${String(month+1).padStart(2,"0")}_${String(d).padStart(2,"0")}`; };
  const getP = (idx, d) => (personale.presenze||{})[presKey(idx,d)] || { entrata:"", uscita:"", tipo:"lavoro", nota:"" };
  const updP = (idx, d, f, v) => {
    const k = presKey(idx,d);
    const presenze = {...(personale.presenze||{}), [k]: {...getP(idx,d), [f]: v}};
    save({...personale, presenze});
  };

  const dip = (personale.dipendenti||[])[dipIdx];
  if (!dip) return (
    <div style={{minHeight:"100vh",background:"var(--cp-bg)",color:"var(--cp-text)",padding:20,textAlign:"center",
      fontFamily:"system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",fontSize:14}}>
      <div style={{margin:"60px 0 16px",fontWeight:700}}>In {MONTHS[month]} {year} non eri in elenco. Scegli un altro mese:</div>
      <div style={{display:"flex",gap:8,maxWidth:340,margin:"0 auto 16px"}}>
        {[
          {val:year,set:setYear,opts:Array.from({length:todayY-2023+3},(_,i)=>({v:2023+i,l:2023+i}))},
          {val:month,set:setMonth,opts:MONTHS.map((m,i)=>({v:i,l:m}))},
        ].map((s,i)=>(
          <select key={i} value={s.val} onChange={e=>s.set(+e.target.value)}
            style={{flex:1,background:"var(--cp-bg2)",color:"var(--cp-text)",border:"1px solid var(--cp-border)",padding:"10px 8px",borderRadius:8,fontSize:15,fontFamily:"inherit"}}>
            {s.opts.map(o=><option key={o.v} value={o.v}>{o.l}</option>)}
          </select>
        ))}
      </div>
      <button onClick={()=>{ setYear(todayY); setMonth(todayM); setDay(todayD); }} style={{background:"var(--cp-bg2)",color:"#4ade80",border:"1px solid var(--cp-border)",borderRadius:8,padding:"10px 16px",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:"inherit",marginRight:8}}>Torna a oggi</button>
      <button onClick={onLock} style={{background:"var(--cp-bg2)",color:"#60a5fa",border:"1px solid var(--cp-border)",borderRadius:8,padding:"10px 16px",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>Esci</button>
    </div>
  );

  const p   = getP(dipIdx, day);
  const isRisto = (dip.ruolo||"bar") === "risto";
  const ore = oreGiorno(p);
  const locked = isPast;

  return (
    <div style={{minHeight:"100vh",background:"var(--cp-bg)",color:"var(--cp-text)",
      fontFamily:"system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",maxWidth:700,margin:"0 auto",paddingBottom:60}}>

      {/* HEADER */}
      <div style={{background:"var(--cp-header)",padding:"18px 16px 12px",
        position:"sticky",top:0,zIndex:20,borderBottom:"1px solid #1e3a5f"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <div>
            <div style={{fontSize:15,fontWeight:800,letterSpacing:2,color:"#60a5fa"}}>◈ CASSA PRO</div>
            <div style={{fontSize:12.5,color:"#60a5fa88"}}>{dip.nome}</div>
          </div>
          <div style={{display:"flex",gap:8,alignItems:"center"}}>
            {flash&&<span style={{background:"var(--cp-bg2)",color:"#60a5fa",padding:"3px 10px",borderRadius:20,fontSize:12.5,fontWeight:700}}>✓ SALVATO</span>}
            <button onClick={onLock} style={{background:"var(--cp-bg2)",color:"#60a5fa",
              border:"1px solid #1e3a5f",padding:"6px 12px",borderRadius:8,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              🔒 Esci
            </button>
          </div>
        </div>
        {/* Selettori — solo giorno corrente e mese (per vedere storico) */}
        <div style={{display:"flex",gap:8,marginTop:10}}>
          {[
            {val:year,set:setYear,opts:Array.from({length:new Date().getFullYear()-2023+3},(_,i)=>({v:2023+i,l:2023+i}))},
            {val:month,set:setMonth,opts:MONTHS.map((m,i)=>({v:i,l:m}))},
            {val:day,set:setDay,opts:Array.from({length:days},(_,i)=>({v:i+1,l:i+1}))},
          ].map((s,i)=>(
            <select key={i} value={s.val} onChange={e=>s.set(+e.target.value)}
              style={{flex:1,background:"var(--cp-bg2)",color:"var(--cp-text)",border:"1px solid #1e3a5f",
                padding:"7px 8px",borderRadius:8,fontSize:13,fontFamily:"inherit"}}>
              {s.opts.map(o=><option key={o.v} value={o.v}>{o.l}</option>)}
            </select>
          ))}
        </div>
      </div>

      <div style={{padding:"10px 8px"}}>

        {/* Banner giorno bloccato */}
        {locked&&(
          <div style={{background:"#1a0a00",border:"1px solid #713f12",borderRadius:10,
            padding:"10px 14px",marginBottom:14,fontSize:13,color:"#f97316",fontWeight:700}}>
            🔒 Giorno passato — sola lettura. Solo il giorno corrente è modificabile.
          </div>
        )}

        {/* Card inserimento presenze */}
        <div style={{background:"var(--cp-bg3)",borderRadius:14,borderLeft:`4px solid ${locked?"#334155":"#60a5fa"}`,
          padding:16,marginBottom:14,opacity:locked?0.8:1}}>
          <div style={{fontSize:12.5,color:locked?"var(--cp-text4)":"#60a5fa",fontWeight:800,letterSpacing:1,marginBottom:12}}>
            {String(day).padStart(2,"0")}/{String(month+1).padStart(2,"0")}/{year}
            {isToday&&<span style={{marginLeft:8,background:"var(--cp-bg2)",color:"#4ade80",padding:"2px 8px",borderRadius:10,fontSize:11.5}}>OGGI</span>}
          </div>

          {isRisto ? (
            /* RISTORAZIONE — turni pranzo/cena (sotto anche gli orari) */
            <div style={{display:"flex",gap:10,marginBottom:12}}>
              {[
                {field:"turno_pranzo", label:"☀️ Turno Pranzo"},
                {field:"turno_cena",   label:"🌙 Turno Cena"},
              ].map(({field,label})=>(
                <div key={field}
                  style={{flex:1,display:"flex",alignItems:"center",gap:8,
                    background:p[field]?"#052e16":"var(--cp-bg4)",borderRadius:10,padding:"14px 12px",
                    border:`2px solid ${p[field]?"#4ade80":"var(--cp-border)"}`,
                    opacity:locked?0.55:1,
                    cursor:locked?"not-allowed":"pointer"}}
                  onClick={()=>{ if(!locked) updP(dipIdx,day,field,!p[field]); }}>
                  <div style={{width:18,height:18,borderRadius:3,flexShrink:0,
                    background:p[field]?"#4ade80":"var(--cp-border)",
                    display:"flex",alignItems:"center",justifyContent:"center",
                    border:`2px solid ${p[field]?"#4ade80":"var(--cp-text3)"}`}}>
                    {p[field]&&<span style={{color:"#052e16",fontSize:13,fontWeight:900,lineHeight:1}}>✓</span>}
                  </div>
                  <span style={{fontSize:13,fontWeight:700,color:p[field]?"#4ade80":"var(--cp-text3)"}}>{label}</span>
                </div>
              ))}
            </div>
          ) : null}
          {(<>
            {/* tipo giornata (solo bar) + orario (bar e ristorazione) */}
            {!isRisto&&<div style={{marginBottom:12}}>
              <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:700,marginBottom:4}}>TIPO GIORNATA</div>
              <select value={p.tipo||"lavoro"} disabled={locked}
                onChange={e=>updP(dipIdx,day,"tipo",e.target.value)}
                style={{width:"100%",background:"var(--cp-bg4)",color:locked?"var(--cp-text4)":TIPO_COLOR[p.tipo||"lavoro"],
                  border:"1px solid var(--cp-border)",padding:"10px 12px",borderRadius:8,
                  fontSize:13,fontFamily:"inherit",fontWeight:700,cursor:locked?"not-allowed":"pointer"}}>
                {Object.entries(TIPO_IT).map(([k,v])=><option key={k} value={k}>{v}</option>)}
              </select>
            </div>}
            {(isRisto||p.tipo==="lavoro"||!p.tipo)&&(()=>{
              const campoOra = (label, field, ph) => (
                <div key={field} style={{flex:1}}>
                  <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:700,marginBottom:4}}>{label}</div>
                  <input type="text" value={p[field]||""} disabled={locked}
                    onChange={e=>updP(dipIdx,day,field,e.target.value)}
                    onBlur={e=>{ const v=fmtOra(e.target.value); if(v!==e.target.value) updP(dipIdx,day,field,v); }}
                    placeholder={ph} inputMode="numeric"
                    style={{width:"100%",background:"var(--cp-bg4)",color:locked?"var(--cp-text4)":"var(--cp-text)",
                      border:`1px solid ${locked?"var(--cp-bg3)":"var(--cp-border)"}`,borderRadius:7,
                      padding:"10px",fontSize:16,fontWeight:700,fontFamily:"inherit",boxSizing:"border-box",cursor:locked?"not-allowed":"text"}}/>
                </div>
              );
              const spez = isSpezzato(p);
              return (<>
                <div style={{display:"flex",gap:8,marginBottom:8}}>
                  {campoOra(spez?"ENTRATA 1":"ENTRATA","entrata","es. 8")}
                  {campoOra(spez?"USCITA 1":"USCITA","uscita","es. 13")}
                  <div style={{flex:1}}>
                    <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:700,marginBottom:4}}>ORE</div>
                    <div style={{background:"var(--cp-bg4)",border:"1px solid var(--cp-border)",borderRadius:7,
                      padding:"10px",fontSize:16,fontWeight:800,color:"#4ade80",textAlign:"center"}}>
                      {fmtOre(ore)}{ore>12&&" ⚠️"}
                    </div>
                  </div>
                </div>
                {spez ? (
                  <div style={{display:"flex",gap:8,marginBottom:12,alignItems:"flex-end"}}>
                    {campoOra("ENTRATA 2","entrata2","es. 17")}
                    {campoOra("USCITA 2","uscita2","es. 21")}
                    <div style={{flex:1}}>
                      {!locked&&<button type="button" onClick={()=>{ const pres={...(personale.presenze||{}), [presKey(dipIdx,day)]:{...p, entrata2:"", uscita2:"", spezzato:false}}; save({...personale, presenze:pres}); }}
                        style={{width:"100%",background:"var(--cp-bg4)",color:"#f87171",border:"1px solid var(--cp-border)",borderRadius:7,padding:"10px 4px",fontSize:12.5,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>✕ Togli</button>}
                    </div>
                  </div>
                ) : (!locked&&
                  <button type="button" onClick={()=>updP(dipIdx,day,"spezzato",true)}
                    style={{width:"100%",background:"transparent",color:"#60a5fa",border:"1px dashed #1e3a5f",borderRadius:7,padding:"9px",fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit",marginBottom:12}}>
                    + Turno spezzato (2° orario)
                  </button>
                )}
              </>);
            })()}
          </>)}

          {/* Note */}
          <div>
            <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:700,marginBottom:4}}>NOTE</div>
            <input type="text" value={p.nota||""} disabled={locked}
              onChange={e=>updP(dipIdx,day,"nota",e.target.value)}
              placeholder="Note..."
              style={{width:"100%",background:"var(--cp-bg4)",color:locked?"var(--cp-text4)":"var(--cp-text)",
                border:`1px solid ${locked?"var(--cp-bg3)":"var(--cp-border)"}`,borderRadius:7,
                padding:"10px",fontSize:13,fontFamily:"inherit",boxSizing:"border-box",cursor:locked?"not-allowed":"text"}}/>
          </div>
        </div>

        {/* Storico mese — oggi in cima, passati sotto */}
        <div style={{background:"var(--cp-bg3)",borderRadius:12,border:"1px solid var(--cp-border)",borderLeft:"4px solid #334155",padding:14}}>
          <div style={{fontSize:12.5,color:"var(--cp-text4)",fontWeight:800,letterSpacing:1,marginBottom:10}}>
            STORICO — {MONTHS[month]} {year}
          </div>
          {Array.from({length:days},(_,gi)=>{
            const d = days - gi; // ordine inverso: oggi prima
            const pp=getP(dipIdx,d);
            const oo= oreGiorno(pp);
            const has = isRisto
              ? (pp.turno_pranzo||pp.turno_cena||pp.entrata||pp.uscita)
              : (pp.entrata||pp.uscita||pp.tipo==="malattia"||pp.tipo==="ferie"||pp.tipo==="permesso"||pp.tipo==="assenza");
            if(!has) return null;
            const wd=new Date(year,month,d).toLocaleDateString("it-IT",{weekday:"short"});
            const isTod=year===todayY&&month===todayM&&d===todayD;
            return (
              <div key={d} onClick={()=>setDay(d)}
                style={{display:"flex",justifyContent:"space-between",padding:"8px 6px",
                  borderBottom:"1px solid var(--cp-border)",fontSize:13,cursor:"pointer",
                  background:isTod?"var(--cp-bg2)":"transparent",borderRadius:isTod?4:0}}>
                <span style={{color:isTod?"#60a5fa":"var(--cp-text3)"}}>{wd} {d}{isTod?" 📍":""}</span>
                <span style={{color:TIPO_COLOR[pp.tipo||"lavoro"],fontWeight:700}}>
                  {isRisto
                    ? ([pp.turno_pranzo&&"☀️Pranzo", pp.turno_cena&&"🌙Cena"].filter(Boolean).join(" + ")||"—") + (oo>0?` · ${fmtOre(oo)}`:"")
                    : pp.tipo&&pp.tipo!=="lavoro" ? TIPO_IT[pp.tipo] : fmtOre(oo)}
                  {pp.entrata&&` (${testoOrari(pp)})`}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// Pagamenti veri di un dipendente, divisi in contanti e bonifico
function PagaStipendio({ totale, pag, mese, onPaga, onElimina }) {
  const d = new Date(), oggi = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  const [data, setData] = useState(oggi);
  const [cont, setCont] = useState("");
  const [boni, setBoni] = useState("");
  const resta = Math.round((totale - pag.tot) * 100) / 100;
  const importo = n(cont) + n(boni);
  const ok = n(cont) >= 0 && n(boni) >= 0 && importo > 0 && /^\d{4}-\d{2}-\d{2}$/.test(data) && data <= oggi;
  const it = (k) => k.split("-").reverse().join("/");
  const btn = {flex:1,background:"var(--cp-bg2)",color:"var(--cp-text2)",border:"1px solid var(--cp-border2)",borderRadius:8,padding:"8px 6px",fontSize:12.5,fontWeight:700,cursor:"pointer",fontFamily:"inherit"};
  return (
    <Block title={"💶 Pagato — "+mese} accent="#f97316">
      {pag.righe.map(r=>(
        <div key={r.k+"_"+r.i} style={{display:"flex",alignItems:"center",gap:8,padding:"7px 0",borderBottom:"1px solid var(--cp-border)",fontSize:13}}>
          <span style={{color:"var(--cp-text3)",fontWeight:700}}>{it(r.k)}</span>
          <span style={{flex:1,color:"var(--cp-text)",fontWeight:700}}>{[r.cont&&`💵 ${eur(r.cont)}`, r.ele&&`🏦 ${eur(r.ele)}`].filter(Boolean).join("  ")}</span>
          <button onClick={()=>{ if(window.confirm(`Eliminare il pagamento del ${it(r.k)}?`)) onElimina(r.k, r.i); }} aria-label="Elimina pagamento"
            style={{background:"#450a0a",color:"#f87171",border:"none",borderRadius:6,padding:"4px 10px",fontSize:12.5,cursor:"pointer",fontFamily:"inherit"}}>✕</button>
        </div>
      ))}
      <RRow label="💵 Pagato in contanti" val={eur(pag.cont)} color="#4ade80"/>
      <RRow label="🏦 Pagato con bonifico" val={eur(pag.ele)} color="#4ade80"/>
      <RRow label={resta>=0?"RESTA DA PAGARE":"PAGATO IN PIÙ"} val={eur(Math.abs(resta))} color={resta>0?"#f97316":"#4ade80"} bold/>
      <div style={{height:10}}/>
      <Row>
        <Fld label="💵 Contanti (€)" val={cont} set={setCont}/>
        <Fld label="🏦 Bonifico (€)" val={boni} set={setBoni}/>
      </Row>
      {resta>0&&(
        <div style={{display:"flex",gap:6,marginBottom:8}}>
          <button onClick={()=>{ setCont(String(resta)); setBoni(""); }} style={btn}>Tutto in contanti</button>
          <button onClick={()=>{ setBoni(String(resta)); setCont(""); }} style={btn}>Tutto con bonifico</button>
        </div>
      )}
      <Lbl c="Giorno del pagamento"/>
      <input type="date" value={data} max={oggi} onChange={e=>setData(e.target.value)}
        style={{width:"100%",background:"var(--cp-inp)",color:"var(--cp-text)",border:"1px solid var(--cp-border)",borderRadius:8,padding:"8px 10px",fontSize:16,fontWeight:700,boxSizing:"border-box",fontFamily:"inherit",marginBottom:8}}/>
      <button disabled={!ok} onClick={()=>{ onPaga({data,cont,boni}); setCont(""); setBoni(""); }}
        style={{width:"100%",background:ok?"#166534":"var(--cp-bg4)",color:ok?"#ffffff":"var(--cp-text4)",border:"none",borderRadius:10,padding:13,fontSize:14,fontWeight:800,cursor:ok?"pointer":"default",fontFamily:"inherit"}}>
        ✓ Segna pagato{importo>0?` ${eur(importo)}`:""}
      </button>
      <div style={{fontSize:11.5,color:"var(--cp-text3)",margin:"8px 0 6px",lineHeight:1.4}}>
        Conta come spesa nel giorno e nel mese in cui paghi. I contanti escono anche dalla cassa. Un acconto si segna qui, non anche in "Anticipo".
      </div>
    </Block>
  );
}

export default function App() {
  const now = new Date();
  const [all, setAll] = useState(load);

  // ── PIN STATE v3 ──
  // Migrazione ID dipendenti: assegna id=indice ai dipendenti esistenti senza id
  // (così presenze e PIN storici, salvati per indice, restano collegati)
  useEffect(() => {
    if (localStorage.getItem("cassapro_dipid_migrated")) return;
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)||"{}");
    let changed = false;
    Object.keys(stored).forEach(k => {
      if (k.startsWith("personale_") && stored[k]?.dipendenti) {
        stored[k].dipendenti = stored[k].dipendenti.map((d,i) => {
          if (!d.id) { changed = true; return {...d, id: String(i)}; }
          return d;
        });
      }
    });
    if (changed) { localStorage.setItem(STORAGE_KEY, JSON.stringify(stored)); setAll(stored); }
    localStorage.setItem("cassapro_dipid_migrated","1");
  }, []);

  const [pinScreen, setPinScreen] = useState(() => {
    const s = getSession();
    if (s) return null;
    if (!hasAdminPIN()) return null;
    return "choose_role";
  });
  const [currentRole, setCurrentRole] = useState(() => {
    const s = getSession();
    return s ? s.role : (hasAdminPIN() ? null : "admin");
  });
  const [currentDipIdx, setCurrentDipIdx] = useState(() => {
    const s = getSession();
    if (!s || s.dipIdx == null) return null;
    if (typeof s.dipIdx === "string") return s.dipIdx;
    const o = new Date(), d = personaleDelMese(all, o.getFullYear(), o.getMonth()).dipendenti[s.dipIdx]; // sessione vecchia: posizione → ID
    return d ? String(dipId(d, s.dipIdx)) : null;
  });
  const [pinMode, setPinMode] = useState(null);
  const [pinModeTarget, setPinModeTarget] = useState(null); // idx dipendente per setup PIN

  // ── INATTIVITÀ ──
  // Timeout in minuti per ruolo — salvato in localStorage così persiste
  const INACTIVITY_KEY = "cassapro_inactivity_cfg";
  const getInactivityCfg = () => {
    try { return JSON.parse(localStorage.getItem(INACTIVITY_KEY) || '{"admin":30,"dipendente":10}'); }
    catch { return { admin:30, dipendente:10 }; }
  };
  const [inactivityCfg, setInactivityCfg] = useState(getInactivityCfg);
  const inactivityTimer = useRef(null);
  const lastActivity = useRef(Date.now());

  const saveInactivityCfg = (cfg) => {
    setInactivityCfg(cfg);
    localStorage.setItem(INACTIVITY_KEY, JSON.stringify(cfg));
  };

  const lockDueToInactivity = () => {
    if (!hasAdminPIN()) return; // nessun PIN impostato, niente blocco
    clearSession();
    setPinScreen(hasAdminPIN() ? "choose_role" : null);
    setCurrentRole(null);
    setCurrentDipIdx(null);
  };

  const resetInactivityTimer = () => {
    lastActivity.current = Date.now();
  };

  useEffect(() => {
    if (!hasAdminPIN() || !currentRole) return; // no PIN o non loggato → no timer
    const minutes = inactivityCfg[currentRole] || 30;
    const ms = minutes * 60 * 1000;

    const check = () => {
      if (Date.now() - lastActivity.current >= ms) {
        lockDueToInactivity();
      }
    };

    inactivityTimer.current = setInterval(check, 10000); // controlla ogni 10s
    return () => clearInterval(inactivityTimer.current);
  }, [currentRole, inactivityCfg]);

  useEffect(() => {
    const events = ["click","touchstart","keydown","mousemove","scroll"];
    const handler = () => resetInactivityTimer();
    events.forEach(e => window.addEventListener(e, handler, { passive:true }));
    return () => events.forEach(e => window.removeEventListener(e, handler));
  }, []);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/service-worker.js").catch(() => {});
    }
  }, []);
  const [year, setYear] = useState(now.getFullYear());
  const [darkMode, setDarkMode] = useState(() => localStorage.getItem("cassapro_theme") !== "light");

  // Applica tema come CSS variables globali
  useEffect(() => {
    const r = document.documentElement;
    if (darkMode) {
      r.style.setProperty("--cp-bg",      "#05090f");
      r.style.setProperty("--cp-bg2",     "#0d1526");
      r.style.setProperty("--cp-bg3",     "#0f1923");
      r.style.setProperty("--cp-bg4",     "#080e1c");
      r.style.setProperty("--cp-border",  "#1e293b");
      r.style.setProperty("--cp-border2", "#1e3a5f");
      r.style.setProperty("--cp-text",    "#e2e8f0");
      r.style.setProperty("--cp-text2",   "#cbd5e1");
      r.style.setProperty("--cp-text3",   "#a3b1c4");
      r.style.setProperty("--cp-text4",   "#8796ab");
      r.style.setProperty("--cp-header",  "#0a1520");
      r.style.setProperty("--cp-oro",     "#f5c542");
      r.style.setProperty("--cp-inp",     "#080e1c");
      r.style.setProperty("--cp-sel",     "#080e1c");
    } else {
      r.style.setProperty("--cp-bg",      "#f1f5f9");
      r.style.setProperty("--cp-bg2",     "#ffffff");
      r.style.setProperty("--cp-bg3",     "#ffffff");
      r.style.setProperty("--cp-bg4",     "#f0f4f8");
      r.style.setProperty("--cp-border",  "#cbd5e1");
      r.style.setProperty("--cp-border2", "#93c5fd");
      r.style.setProperty("--cp-text",    "#0f172a");
      r.style.setProperty("--cp-text2",   "#334155");
      r.style.setProperty("--cp-text3",   "#475569");
      r.style.setProperty("--cp-text4",   "#55657a");
      r.style.setProperty("--cp-header",  "#ffffff");
      r.style.setProperty("--cp-oro",     "#96690a"); // oro più scuro: si legge sul bianco
      r.style.setProperty("--cp-inp",     "#ffffff");
      r.style.setProperty("--cp-sel",     "#f8fafc");
    }
    document.body.style.background = darkMode ? "#05090f" : "#f1f5f9";
  }, [darkMode]);

  const T = {
    bg:     "var(--cp-bg)",
    bg2:    "var(--cp-bg2)",
    bg3:    "var(--cp-bg3)",
    bg4:    "var(--cp-bg4)",
    border: "var(--cp-border)",
    border2:"var(--cp-border2)",
    text:   "var(--cp-text)",
    text2:  "var(--cp-text2)",
    text3:  "var(--cp-text3)",
    text4:  "var(--cp-text4)",
    header: "var(--cp-header)",
    inp:    "var(--cp-inp)",
    sel:    "var(--cp-sel)",
  };
  const [month, setMonth] = useState(now.getMonth());
  const [day, setDay] = useState(now.getDate());
  // App rimasta aperta oltre mezzanotte: lo dico, senza cambiare giorno da solo (magari stai chiudendo la cassa di ieri)
  const isoData = (d) => dk(d.getFullYear(), d.getMonth(), d.getDate());
  useEffect(() => { const mx = dim(year, month); if (day > mx) setDay(mx); }, [year, month, day]); // dal 31 a un mese più corto
  const giornoAperto = useRef(isoData(now));
  const [oggiVero, setOggiVero] = useState(() => isoData(now));
  useEffect(() => {
    const agg = () => setOggiVero(isoData(new Date()));
    const t = setInterval(agg, 60000);
    document.addEventListener("visibilitychange", agg); window.addEventListener("focus", agg);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", agg); window.removeEventListener("focus", agg); };
  }, []); // eslint-disable-line
  const [tab, setTab] = useState("incassi");
  const [showSettings, setShowSettings] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [settings, setSettings] = useState(loadSettings);
  const updSetting = (k, v) => { const s={...settings,[k]:v}; setSettings(s); saveSettings(s); };
  const fieldOn  = (id) => settings[`field_${id}`] !== false;  // default ON
  const tabOn    = (id) => settings[`tab_${id}`]   !== false;  // default ON
  const [view, setView] = useState("day"); // "day" | "month" | "annual"
  const [flash, setFlash] = useState(false);
  const [selDip, setSelDip] = useState(null);
  const [meseVista, setMeseVista] = useState("incassi"); // tabella del mese: "incassi" | "cassa"
  useEffect(() => { if (tab === "personale" || tab === "riepilogo" || view !== "day") loadPDF().catch(() => {}); }, [tab, view]);
  const [confirmDelDip, setConfirmDelDip] = useState(null);
  const [confirmRemPinDip, setConfirmRemPinDip] = useState(null);
  const [confirmRemAdminPIN, setConfirmRemAdminPIN] = useState(false);
  const [driveStatus, setDriveStatus] = useState("");
  const [restoreStatus, setRestoreStatus] = useState("");
  const [notaOpen, setNotaOpen] = useState(false);

  const DRIVE_SYNC_KEY = "cassapro_drive_sync"; // versione di Drive che questo telefono conosce
  const [driveData, setDriveData] = useState("");
  const [copiaC, setCopiaC] = useState(() => !!localStorage.getItem(COPIA_KEY));
  const segnaSync = (t) => {
    localStorage.setItem("cassapro_last_backup", new Date().toISOString());
    if (t) localStorage.setItem(DRIVE_SYNC_KEY, t);
  };
  const handleDriveSave = async (forza) => {
    setDriveStatus("syncing");
    try {
      const token = await gdriveAuth();
      const file = await gdriveFindFile(token);
      // Su Drive c'è un salvataggio più recente fatto da un altro dispositivo? Chiedo prima di coprirlo
      if (file && forza !== true) {
        const noto = localStorage.getItem(DRIVE_SYNC_KEY);
        const rif = noto ? new Date(noto).getTime() : new Date(localStorage.getItem("cassapro_last_backup") || 0).getTime() + 120000;
        if (new Date(file.modifiedTime).getTime() > rif) {
          setDriveData(new Date(file.modifiedTime).toLocaleString("it-IT", { dateStyle:"short", timeStyle:"short" }));
          setDriveStatus("confirm_save"); return;
        }
      }
      const r = await gdriveSave(token, JSON.stringify(all, null, 2), file?.id);
      segnaSync(r.modifiedTime);
      setDriveStatus("ok");
      setTimeout(() => setDriveStatus(""), 3000);
    } catch(e) {
      console.error(e);
      setDriveStatus("error");
      setTimeout(() => setDriveStatus(""), 4000);
    }
  };
  const sostituisciDati = (nuovi) => {
    if (!datiValidi(nuovi)) throw new Error("Backup non valido");
    copiaPrima(); setCopiaC(!!localStorage.getItem(COPIA_KEY));
    const d = normDecimals(nuovi);
    setAll(d); persist(d);
  };

  const handleDriveLoad = async () => {
    setDriveStatus("confirm_load");
  };

  const handleDriveLoadConfirmed = async () => {
    setDriveStatus("syncing");
    try {
      const token = await gdriveAuth();
      const file = await gdriveFindFile(token);
      if (!file) { setDriveStatus("nobackup"); setTimeout(()=>setDriveStatus(""),3000); return; }
      sostituisciDati(await gdriveLoad(token, file.id));
      segnaSync(file.modifiedTime);
      setDriveStatus("ok");
      setTimeout(() => setDriveStatus(""), 3000);
    } catch(e) {
      console.error(e);
      setDriveStatus("error");
      setTimeout(() => setDriveStatus(""), 4000);
    }
  };

  const KEY = dk(year,month,day);
  const NKEY = nextDk(year,month,day);
  const MKEY = mk(year,month);
  const VKEY = vk(year,month);
  const today = all[KEY] || emptyDay();
  const calc = calcDay(today);
  const aggi = all[MKEY] || emptyAggiMese();
  const versamenti = all[VKEY] || [];

  const save = (updated) => { setAll(updated); if (persist(updated)) { setFlash(true); setTimeout(()=>setFlash(false),1200); } };

  const upd = (f, v) => {
    const updatedDay = {...today, [f]: v};
    let updated = {...all, [KEY]: updatedDay};
    // Auto-fill: pf_domani → diventa pf_ieri del giorno dopo
    if (f === "pf_domani") {
      const nextDay = all[NKEY] || emptyDay();
      updated = {...updated, [NKEY]: {...nextDay, pf_ieri: v}};
    }
    if (f === "monete_domani") {
      const nextDay = all[NKEY] || emptyDay();
      updated = {...updated, [NKEY]: {...nextDay, monete_oggi: v}};
    }
    if (f === "debiti_domani") {
      const nextDay = all[NKEY] || emptyDay();
      updated = {...updated, [NKEY]: {...nextDay, debiti_oggi: v}};
    }
    save(updated);
  };

  // Dopo uno o più giorni di chiusura "Ieri" resta vuoto: propongo l'ultimo "Domani" lasciato
  const riprese = [["PF","pf_ieri","pf_domani"],["Monete","monete_oggi","monete_domani"],["Debiti","debiti_oggi","debiti_domani"]].map(([nome,fi,fd]) => {
    if (String(today[fi] ?? "").trim() !== "") return null;
    for (let i = 1; i <= 45; i++) {
      const dt = new Date(year, month, day - i);
      const g = all[dk(dt.getFullYear(), dt.getMonth(), dt.getDate())];
      if (!g) continue;
      if (String(g[fd] ?? "").trim() !== "") return n(g[fd]) ? { nome, fi, val:g[fd], data:`${dt.getDate()}/${dt.getMonth()+1}` } : null;
      if (isIncassoDay(g)) return null; // giorno lavorato senza "Domani": non invento
    }
    return null;
  }).filter(Boolean);
  const applicaRiprese = () => save({...all, [KEY]: {...today, ...Object.fromEntries(riprese.map(r=>[r.fi, r.val]))}});

  const updSpesa = (i,f,v) => { const sp=[...(today.spese||[])]; sp[i]={...sp[i],[f]:v}; upd("spese",sp); };
  const addSpesa = () => upd("spese",[...(today.spese||[]),emptySpesa()]);
  const delSpesa = (i) => upd("spese",(today.spese||[]).filter((_,j)=>j!==i));

  // Versamenti
  const updVersamento = (i,f,v) => { const vs=[...versamenti]; vs[i]={...vs[i],[f]:v}; save({...all,[VKEY]:vs}); };
  const addVersamento = () => save({...all,[VKEY]:[...versamenti,emptyVersamento()]});
  const delVersamento = (i) => save({...all,[VKEY]:versamenti.filter((_,j)=>j!==i)});
  const totVersati = versamenti.reduce((s,x)=>s+n(x.importo),0);

  // Aggi
  const updAggio = (voce,i,f,v) => { const cur=[...(aggi[voce]||[emptyAggio()])]; cur[i]={...cur[i],[f]:v}; save({...all,[MKEY]:{...aggi,[voce]:cur}}); };
  const addAggio = (voce) => { const cur=[...(aggi[voce]||[])]; save({...all,[MKEY]:{...aggi,[voce]:[...cur,emptyAggio()]}}); };
  const delAggio = (voce,i) => { const cur=(aggi[voce]||[]).filter((_,j)=>j!==i); save({...all,[MKEY]:{...aggi,[voce]:cur.length?cur:[emptyAggio()]}}); };
  const totAggio = (voce) => (aggi[voce]||[]).reduce((s,x)=>s+n(x.importo),0);
  // Voci aggi nascoste (salvate nei dati, quindi uguali su tutti i dispositivi).
  // Una voce nascosta ricompare da sola nei mesi in cui ha un importo, così nessun aggio sparisce dai totali.
  const aggiCfg = all.aggi_config || {};
  const aggiNascoste = aggiCfg.nascoste || [];
  const nascondiVoce = (v) => save({...all, aggi_config:{...aggiCfg, nascoste:[...aggiNascoste.filter(x=>x!==v), v]}});
  const mostraVoce   = (v) => save({...all, aggi_config:{...aggiCfg, nascoste:aggiNascoste.filter(x=>x!==v)}});
  const totAggiBar = AGGI_BAR_VOCI.reduce((s,v)=>s+totAggio(v),0);
  const totAggiTab = AGGI_TAB_VOCI.reduce((s,v)=>s+totAggio(v),0);
  const totAggi = totAggiBar + totAggiTab;

  // ── PERSONALE ──
  const PKEY = pk(year, month);
  const personale = personaleDelMese(all, year, month);

  const savePers = (updated) => { save({...all, [PKEY]: updated}); };

  const addDipendente = () => {
    const dips = [...(personale.dipendenti||[]), emptyDipendente()];
    savePers({...personale, dipendenti: dips});
  };
  const updDipendente = (i, f, v) => {
    const dips = [...(personale.dipendenti||[])];
    dips[i] = {...dips[i], [f]: v};
    savePers({...personale, dipendenti: dips});
  };
  const delDipendente = (i) => {
    const dips = (personale.dipendenti||[]).filter((_,j)=>j!==i);
    savePers({...personale, dipendenti: dips, svuotato: dips.length === 0});
  };

  // Segna pagato: diventa una spesa del giorno scelto (contanti = esce dalla cassa, bonifico = solo guadagno)
  const addPagamentoDip = (i, { data, cont, boni }) => {
    const dip = personale.dipendenti[i], g = all[data] || {};
    const sp = { ...emptySpesa(), dove: `Stipendio ${dip.nome || `dipendente #${i+1}`}`, tipo: "stipendio", contante: n(cont) ? String(n(cont)) : "", elettronico: n(boni) ? String(n(boni)) : "",
      nota: `${MONTHS[month]} ${year}`, stip: { id: String(dipId(dip, i)), y: year, m: month } };
    save({ ...all, [data]: { ...emptyDay(), ...g, spese: [...(g.spese || []), sp] } });
  };
  const delPagamentoDip = (k, i) => save({ ...all, [k]: { ...all[k], spese: all[k].spese.filter((_, j) => j !== i) } });

  const presKey = (dipIdx, d) => { const id = dipId((personale.dipendenti||[])[dipIdx], dipIdx); return `${id}_${year}_${String(month+1).padStart(2,"0")}_${String(d).padStart(2,"0")}`; };
  const getPresenza = (dipIdx, d) => (personale.presenze||{})[presKey(dipIdx,d)] || emptyPresenza();
  const updPresenza = (dipIdx, d, f, v) => {
    const pk2 = presKey(dipIdx, d);
    const presenze = {...(personale.presenze||{}), [pk2]: {...getPresenza(dipIdx,d), [f]: v}};
    savePers({...personale, presenze});
  };


  // ── PAGAMENTI ──
  const PGKEY = pgk();
  const pagamenti = all[PGKEY] || [];
  const savePag = (updated) => save({...all, [PGKEY]: updated});
  const addPagamento = () => savePag([...pagamenti, emptyPagamento()]);
  const updPagamento = (i, f, v) => {
    const pg = [...pagamenti];
    pg[i] = {...pg[i], [f]: v};
    savePag(pg);
  };
  const delPagamento = (i) => savePag(pagamenti.filter((_,j)=>j!==i));

  // ── PROMEMORIA ──
  const oggi = new Date();
  oggi.setHours(0,0,0,0);
  const diffGiorni = (dataStr) => {
    if (!dataStr) return null;
    const [d,m,y] = dataStr.split("/").map(Number);
    if (!d||!m||!y) return null;
    const data = new Date(y,m-1,d);
    data.setHours(0,0,0,0);
    return Math.round((data-oggi)/(1000*60*60*24));
  };
  const promemoria = [];
  // Stipendi dipendenti
  // (guardo il mese di oggi e quello prima, qualunque mese sia aperto sullo schermo)
  const vistiStip = new Set();
  [[oggi.getFullYear(), oggi.getMonth()], [new Date(oggi.getFullYear(), oggi.getMonth()-1, 1).getFullYear(), (oggi.getMonth()+11)%12]].forEach(([yy, mm]) => {
    personaleDelMese(all, yy, mm).dipendenti.forEach((dip, di) => {
      if (!dip.data_pagamento || !dip.nome) return;
      const chiave = dip.nome + dip.data_pagamento;
      const diff = diffGiorni(dip.data_pagamento);
      if (diff === null || diff > 7 || diff < -7 || vistiStip.has(chiave)) return;
      vistiStip.add(chiave);
      const pagato = Object.keys(all).some(k => /^\d{4}-\d{2}-\d{2}$/.test(k) && (all[k]?.spese||[]).some(x => x.stip && String(x.stip.id) === String(dipId(dip, di)))
        && Math.abs(diffGiorni(k.split("-").reverse().join("/")) - diff) <= 10);
      if (pagato) return;
      promemoria.push({ tipo: diff < 0 ? "scaduto" : diff === 0 ? "oggi" : "presto", testo: `Stipendio ${dip.nome}`, data: dip.data_pagamento, diff });
    });
  });
  // Promemoria backup
  const lastBackup = localStorage.getItem("cassapro_last_backup");
  if (!lastBackup) {
    promemoria.push({ tipo:"backup", testo:"Nessun backup ancora — fai il primo backup!", diff:999 });
  } else {
    const daysSince = Math.floor((oggi - new Date(lastBackup)) / (1000*60*60*24));
    if (daysSince >= 7) {
      promemoria.push({ tipo:"backup", testo:`Backup dati — ultimo ${daysSince} giorni fa`, diff:0 });
    }
  }

  // Pagamenti
  pagamenti.filter(p=>!p.pagato).forEach(pag => {
    if (!pag.data_scadenza || !pag.motivo) return;
    const diff = diffGiorni(pag.data_scadenza);
    if (diff !== null && diff <= 7) {
      promemoria.push({ tipo: diff < 0 ? "scaduto" : diff === 0 ? "oggi" : "presto", testo: pag.motivo, importo: pag.importo, data: pag.data_scadenza, diff });
    }
  });

  const calcMensile = (dipIdx) => pagaMese((personale.dipendenti||[])[dipIdx], dipIdx, personale, year, month);

  // Calcolo cassa accumulata (residuo mese precedente + movimenti mese corrente - versamenti)
  const days = dim(year, month);

  // Residuo mese precedente: prendo l'ultimo giorno del mese precedente
  const prevMonth = month === 0 ? 11 : month - 1;
  const prevYear = month === 0 ? year - 1 : year;
  const prevDays = dim(prevYear, prevMonth);
  // Residuo = contante iniziale + tutti i movimenti dei mesi precedenti − tutti i versamenti precedenti
  // (prima prendeva solo il movimento dell'ultimo giorno del mese prima)
  const cassaCfg = all.cassa_config || {};
  const cfgStart = /^\d{4}-\d{2}$/.test(cassaCfg.start||"") ? cassaCfg.start : "";
  const meseKey = (y, m) => `${y}-${String(m+1).padStart(2,"0")}`;
  const curMese = meseKey(year, month);
  const inRange = (y, m) => { const k = meseKey(y, m); return k < curMese && (!cfgStart || k >= cfgStart); };
  let residuoPrecedente = (!cfgStart || cfgStart <= curMese) ? n(cassaCfg.iniziale) : 0;
  Object.keys(all).forEach(k => {
    const md = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k);
    if (md) { if (inRange(+md[1], +md[2]-1) && isRealDay(all[k])) residuoPrecedente += calcConta(all[k]).movimento; return; }
    const mv = /^versamenti_(\d{4})_(\d{1,2})$/.exec(k);
    if (mv && inRange(+mv[1], +mv[2]) && Array.isArray(all[k]))
      residuoPrecedente -= all[k].reduce((s,v)=>s+n(v.importo),0);
  });
  void prevDays; // non più usato
  // Somma progressiva movimenti mese corrente
  const monthRows = Array.from({length:days},(_,i)=>{
    const d = all[dk(year,month,i+1)];
    const c = calcConta(d);
    return {day:i+1,data:d,calc:c};
  });
  // Un giorno è "reale" solo se ha almeno un incasso principale inserito
  const hasRealData = isRealDay;
  const movMensile = monthRows.reduce((s,x)=>s+(hasRealData(x.data)?x.calc.movimento:0),0);
  const cassaAccumulata = residuoPrecedente + movMensile - totVersati;

  const movFinoOggi = monthRows.filter(x=>x.day<=day).reduce((s,x)=>s+(hasRealData(x.data)?x.calc.movimento:0),0);
  const cassaOggi = residuoPrecedente + movFinoOggi - totVersati;

  const mGuadagno    = monthRows.reduce((s,x)=>s+(hasRealData(x.data)?x.calc.guadagno:0),0);
  const mPosMensile  = monthRows.reduce((s,x)=>s+(hasRealData(x.data)?x.calc.pos_bar:0),0);
  const mSpeseMensili= monthRows.reduce((s,x)=>s+(hasRealData(x.data)?x.calc.spese_tot:0),0);
  // Totali spese mensili per categoria
  const mSpeseCat = monthRows.reduce((acc,x)=>{
    if (!hasRealData(x.data)) return acc;
    (x.data.spese||[]).forEach(s=>{
      const tipo = tipoSpesa(s);
      if (tipo==="stipendio") acc.stip += n(s.contante) + n(s.elettronico);
      acc.contMerce  += tipo==="merce" ? n(s.contante) : 0;
      acc.contFisso  += tipo==="fisso" ? n(s.contante) : 0;
      acc.eleMerce   += tipo==="merce" ? n(s.elettronico) : 0;
      acc.eleFisso   += tipo==="fisso" ? n(s.elettronico) : 0;
    });
    return acc;
  }, {contMerce:0, contFisso:0, eleMerce:0, eleFisso:0, stip:0});

  // ── CONTO DEL MESE: da incassi a utile, passo per passo ──
  const mInc = monthRows.reduce((a,x)=>{
    if (!isIncassoDay(x.data)) return a;
    a.bar += n(x.data.bar); a.risto += n(x.data.risto); a.art += n(x.data.art_tabacchi);
    return a;
  }, {bar:0, risto:0, art:0});
  const mIncassi     = mInc.bar + mInc.risto + mInc.art;
  const mSpeseMerce  = mSpeseCat.contMerce + mSpeseCat.eleMerce;
  const mSpeseFisse  = mSpeseCat.contFisso + mSpeseCat.eleFisso;
  const mStipendi    = mSpeseCat.stip; // solo stipendi pagati: già dentro mGuadagno
  const mDaPagare    = (personale.dipendenti||[]).reduce((s,dip,i)=> s + Math.max(0, calcMensile(i).totale - pagamentiDip(all, dipId(dip,i), year, month).tot), 0);
  const mUtile       = mGuadagno + totAggi;

  const ContoMese = () => (
    <Block title={"Conto del mese — "+MONTHS[month]+" "+year} accent="#60a5fa">
      <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:800,margin:"0 0 2px"}}>INCASSI</div>
      <RRow label="Bar (POS compreso)" val={eur(mInc.bar)} color="#4ade80"/>
      {mInc.risto!==0&&<RRow label="Ristorante" val={eur(mInc.risto)} color="#4ade80"/>}
      {mInc.art!==0&&<RRow label="Articoli tabacchi" val={eur(mInc.art)} color="#a3e635"/>}
      <RRow label="= Totale incassi" val={eur(mIncassi)} color="#4ade80" bold/>

      <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:800,margin:"10px 0 2px"}}>SPESE (contanti + elettroniche)</div>
      <RRow label="− Merce" val={eur(-mSpeseMerce)} color="#f87171"/>
      <RRow label="− Costi fissi" val={eur(-mSpeseFisse)} color="#f87171"/>
      <RRow label="− Stipendi pagati" val={eur(-mStipendi)} color="#f87171"/>
      <RRow label="= GUADAGNO NETTO (dopo le spese)" val={eur(mGuadagno)} color={ec(mGuadagno)} bold/>

      <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:800,margin:"10px 0 2px"}}>AGGI</div>
      <RRow label="+ Aggi bar" val={eur(totAggiBar)} color="#fbbf24"/>
      <RRow label="+ Aggi tabacchi" val={eur(totAggiTab)} color="#fb923c"/>
      <RRow label="= UTILE DEL MESE (guadagno + aggi)" val={eur(mUtile)} color={ec(mUtile)} bold/>
      {mDaPagare>0.005&&<RRow label="Stipendi ancora da pagare (non contati)" val={eur(mDaPagare)} color="var(--cp-text3)"/>}
      <div style={{fontSize:11.5,color:"var(--cp-text4)",margin:"6px 0 4px",lineHeight:1.35}}>
        Giochi, Lotteria, Servizi e Distributore non sono guadagno: passano solo nel movimento di cassa. Gli stipendi contano solo quando li segni come pagati nel tab Personale: non riscriverli tra le Spese.
      </div>
    </Block>
  );

  // ── PIN: early returns ──
  // dipCount: cerca i dipendenti in tutti i mesi disponibili (non solo quello corrente)
  const dipCount = (() => {
    // Prima prova il mese corrente
    const curr = personaleDelMese(all, year, month).dipendenti.length;
    if (curr > 0) return curr;
    // Poi cerca in tutti i dati salvati
    let max = 0;
    Object.keys(all).forEach(k => {
      if (k.startsWith("personale_")) {
        const len = all[k]?.dipendenti?.length || 0;
        if (len > max) max = len;
      }
    });
    // Fallback: conta quanti PIN dipendente esistono nel localStorage
    if (max === 0) max = Object.keys(localStorage).filter(k=>k.startsWith(DIP_PIN_PREFIX)).length;
    return max;
  })();

  if (pinScreen === "choose_role") {
    return <PINScreen mode="choose_role" onSuccess={(role) => {
      if (role === "admin") {
        if (hasAdminPIN()) setPinScreen("unlock_admin");
        else { setCurrentRole("admin"); setPinScreen(null); }
      } else {
        const tot = Object.keys(localStorage).filter(k=>k.startsWith(DIP_PIN_PREFIX)).length;
        if (tot > 0) setPinScreen("unlock_dip");
        else setPinScreen("no_dip_pin");
      }
    }}/>;
  }
  if (pinScreen === "no_dip_pin") {
    return <PINScreen mode="choose_role" noDipPin={true} onSuccess={(role) => {
      if (role === "admin") {
        if (hasAdminPIN()) setPinScreen("unlock_admin");
        else { setCurrentRole("admin"); setPinScreen(null); }
      } else setPinScreen("no_dip_pin");
    }}/>;
  }
  if (pinScreen === "unlock_admin") {
    return <PINScreen mode="unlock" role="admin"
      onSuccess={() => { setCurrentRole("admin"); setSession("admin"); setPinScreen(null); }}
      onCancel={(type) => { if(type==="recovery") setPinScreen("recovery"); }}/>;
  }
  if (pinScreen === "unlock_dip") {
    const handleMatchDip = async (pin) => {
      const hash = await hashPIN(pin);
      const keys = Object.keys(localStorage).filter(k=>k.startsWith(DIP_PIN_PREFIX));
      for (const k of keys) {
        if (localStorage.getItem(k) === hash) {
          const id = k.replace(DIP_PIN_PREFIX,"");
          // Risolve ID -> indice nel mese corrente
          const o = new Date();
          const dips = personaleDelMese(all, o.getFullYear(), o.getMonth()).dipendenti;
          const idx = dips.findIndex((d,i)=>String(dipId(d,i))===id);
          if (idx >= 0) return idx;
        }
      }
      return -1;
    };
    const handleSuccessDip = (idx) => {
      setCurrentRole("dipendente");
      const o = new Date(), d = personaleDelMese(all, o.getFullYear(), o.getMonth()).dipendenti[idx];
      const id = String(dipId(d, idx)); // l'ID non cambia mai, la posizione in lista sì
      setYear(o.getFullYear()); setMonth(o.getMonth()); setDay(o.getDate());
      setCurrentDipIdx(id);
      setSession("dipendente", id);
      setPinScreen(null);
    };
    return <PINScreen mode="unlock" role="dipendente"
      onMatchDip={handleMatchDip}
      onSuccess={()=>{}}
      onSuccessDip={handleSuccessDip}
      onCancel={() => setPinScreen("choose_role")}/>;
  }
  if (pinScreen === "recovery") {
    return <PINScreen mode="recovery"
      onSuccess={() => { setCurrentRole("admin"); setPinScreen(null); }}
      onCancel={() => setPinScreen("unlock_admin")}/>;
  }
  if (pinMode) {
    const handlePinModeSuccess = async (_, pin) => {
      if ((pinMode === "setup_dip_idx" || pinMode === "change_dip_idx") && pin) {
        await setDipIdxPIN(pinModeTarget, pin);
        console.log(`PIN dipendente ${pinModeTarget} salvato con hash:`, localStorage.getItem(getDipIdxPINKey(pinModeTarget))?.slice(0,8)+"...");
      }
      setPinMode(null); setPinModeTarget(null);
    };
    return <PINScreen mode={pinMode} role={pinMode.includes("dip")?"dipendente":"admin"}
      dipIdx={pinModeTarget}
      onSuccess={handlePinModeSuccess}
      onCancel={() => { setPinMode(null); setPinModeTarget(null); }}/>;
  }

  // Vista dipendente — solo presenze del dipendente autenticato
  if (currentRole === "dipendente" && currentDipIdx !== null) {
    return <DipendentView all={all} year={year} month={month} day={day}
      setYear={setYear} setMonth={setMonth} setDay={setDay}
      personale={personaleDelMese(all, year, month)}
      onSave={(updated) => { const u={...all,[pk(year,month)]:updated}; setAll(u); persist(u); }}
      onLock={() => { clearSession(); setCurrentRole(null); setCurrentDipIdx(null); setPinScreen("choose_role"); }}
      MONTHS={MONTHS} dim={dim} dk={dk} dipIdx={personaleDelMese(all, year, month).dipendenti.findIndex((d,i)=>String(dipId(d,i))===currentDipIdx)}/>;
  }

  return (
    <div style={{minHeight:"100vh",background:T.bg,color:T.text,fontFamily:"system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",fontWeight:500,maxWidth:700,margin:"0 auto",paddingBottom:110}}>

      {/* HEADER */}
      <div style={{background:"var(--cp-header)",padding:"10px 8px 8px",position:"sticky",top:0,zIndex:20,borderBottom:"1px solid #1e293b"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
          <div>
            <div style={{fontSize:26,lineHeight:1,fontWeight:900,letterSpacing:2,color:"var(--cp-oro,#f5c542)",
              fontFamily:"Georgia,'Times New Roman',serif"}}>{NOME_LOCALE}</div>
            <div style={{fontSize:10.5,color:"var(--cp-text4)",letterSpacing:2}}>CASSA PRO</div>
          </div>
          <div style={{display:"flex",gap:8,alignItems:"center"}}>
            {flash&&<span title="Salvato" style={{background:"var(--cp-bg3)",color:"#4ade80",padding:"3px 8px",borderRadius:20,fontSize:13,fontWeight:800}}>✓</span>}
            {/* Pulsante ricerca */}
            <button onClick={()=>{ setShowSearch(s=>!s); setShowSettings(false); }}
              title="Ricerca"
              style={{background:showSearch?"#1e3a5f":T.bg2,color:showSearch?"#60a5fa":T.text3,
                border:`1px solid ${T.border}`,padding:"6px 10px",borderRadius:8,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              🔍
            </button>
            {/* Pulsante impostazioni */}
            <button onClick={()=>setShowSettings(s=>!s)}
              title="Impostazioni"
              style={{background:showSettings?"#1e3a5f":T.bg2,color:showSettings?"#60a5fa":T.text3,
                border:`1px solid ${T.border}`,padding:"6px 10px",borderRadius:8,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              ⚙️
            </button>
            {/* Pulsante tema */}
            <button onClick={()=>{ const nd=!darkMode; setDarkMode(nd); localStorage.setItem("cassapro_theme",nd?"dark":"light"); }}
              title="Cambia tema"
              style={{background:T.bg2,color:T.text3,border:`1px solid ${T.border}`,padding:"6px 10px",borderRadius:8,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              {darkMode?"☀️":"🌙"}
            </button>
            {/* Pulsante lock */}
            <button
              onClick={() => {
                if (hasAdminPIN()) {
                  clearSession(); setCurrentRole(null); setCurrentDipIdx(null); setPinScreen("choose_role");
                } else {
                  setPinMode("setup_admin");
                }
              }}
              title={hasAdminPIN() ? "Blocca app" : "Imposta PIN"}
              style={{background:"var(--cp-border)",color: hasAdminPIN() ? "#fbbf24" : "var(--cp-text4)",border:"1px solid #334155",padding:"6px 10px",borderRadius:8,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              {hasAdminPIN() ? "🔒" : "🔓"}
            </button>
            <button onClick={()=>setView(v=>v==="day"?"month":v==="month"?"annual":"day")}
              style={{background:"var(--cp-border)",color:"var(--cp-text2)",border:"1px solid #334155",padding:"6px 12px",borderRadius:8,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
              {view==="day"?"MESE ▸":view==="month"?"ANNO ▸":"◂ GIORNO"}
            </button>
          </div>
        </div>
        <div style={{display:"flex",gap:8}}>
          {[
            {val:year,set:setYear,opts:Array.from({length:new Date().getFullYear()-2023+3},(_,i)=>({v:2023+i,l:2023+i}))},
            {val:month,set:setMonth,opts:MONTHS.map((m,i)=>({v:i,l:m}))},
            ...(view==="day"?[{val:day,set:setDay,opts:Array.from({length:days},(_,i)=>({v:i+1,l:i+1}))}]:[]),
          ].map((s,i)=>(
            <select key={i} value={s.val} onChange={e=>s.set(+e.target.value)}
              style={{flex:1,background:"var(--cp-bg2)",color:"var(--cp-text)",border:"1px solid #1e293b",padding:"7px 8px",borderRadius:8,fontSize:13,fontFamily:"inherit"}}>
              {s.opts.map(o=><option key={o.v} value={o.v}>{o.l}</option>)}
            </select>
          ))}
        </div>
      </div>

      {oggiVero!==giornoAperto.current&&KEY===giornoAperto.current&&(
        <button onClick={()=>{ const [a,b,c]=oggiVero.split("-").map(Number); giornoAperto.current=oggiVero; setYear(a); setMonth(b-1); setDay(c); }}
          style={{display:"block",width:"100%",background:"#422006",color:"#fbbf24",border:"none",borderBottom:"1px solid #fbbf24",padding:"11px 12px",fontSize:13.5,fontWeight:800,cursor:"pointer",fontFamily:"inherit",lineHeight:1.4}}>
          🌙 È iniziato un nuovo giorno: stai ancora scrivendo sul {day} {MONTHS[month]}. Tocca qui per passare a oggi.
        </button>
      )}
      {/* ── PROMEMORIA BANNER ── */}
      {promemoria.length > 0 && (
        <div style={{background:"#1a0a00",borderBottom:"1px solid #7c2d12",padding:"10px 16px"}}>
          <div style={{fontSize:11.5,color:"#f97316",fontWeight:800,letterSpacing:1,marginBottom:6}}>⚠️ PROMEMORIA SCADENZE</div>
          {promemoria.map((p,i)=>(
            <div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"5px 0",borderBottom:"1px solid #431407",fontSize:13}}>
              <span style={{color: p.tipo==="scaduto"?"#f87171": p.tipo==="oggi"?"#fbbf24":"#fb923c"}}>
                {p.tipo==="scaduto"?"🔴":p.tipo==="oggi"?"🟡":"🟠"} {p.testo}
                {p.importo ? ` — ${eur(n(p.importo))}` : ""}
              </span>
              <span style={{color:"var(--cp-text3)",fontSize:12.5}}>
                {p.tipo==="backup" ? "Vai su Totali" : p.tipo==="scaduto" ? `Scaduto ${Math.abs(p.diff)}gg fa` : p.tipo==="oggi" ? "Oggi!" : `Tra ${p.diff}gg`}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* ── VISTA MESE ── */}
      {view==="month"&&(
        <div style={{padding:"10px 8px"}}>
          <div style={{fontSize:16,fontWeight:800,marginBottom:6}}>{MONTHS[month]} {year}</div>
          <div style={{display:"flex",gap:6,marginBottom:8}}>
            <button onClick={()=>pdfGuadagniMese(all, year, month)}
              style={{flex:1,background:"var(--cp-bg2)",color:"#4ade80",border:"1px solid #166534",borderRadius:8,padding:"9px 6px",fontSize:13,fontWeight:800,cursor:"pointer",fontFamily:"inherit"}}>📄 PDF solo guadagni</button>
            <button onClick={()=>pdfRiepilogoMese(all, year, month)}
              style={{flex:1,background:"var(--cp-bg2)",color:"#60a5fa",border:"1px solid #1e3a5f",borderRadius:8,padding:"9px 6px",fontSize:13,fontWeight:800,cursor:"pointer",fontFamily:"inherit"}}>📄 PDF completo</button>
          </div>
          <div style={{display:"flex",flexWrap:"wrap",gap:6,marginBottom:8}}>
            <Stat label="Mov. mese" val={eur(movMensile)} accent="#4ade80" big/>
            <Stat label="Versato" val={eur(totVersati)} accent="#f87171"/>
            <Stat label="Cassa attuale" val={eur(cassaAccumulata)} accent={cassaAccumulata>=0?"#60a5fa":"#f87171"} big/>
            <Stat label="Spese mese" val={eur(mSpeseMensili)} accent="#f87171"/>
            <Stat label="Guadagno netto" val={eur(mGuadagno)} accent="#a78bfa"/>
            <Stat label="Utile del mese" val={eur(mUtile)} accent={mUtile>=0?"#4ade80":"#f87171"} big/>
            <Stat label="POS Bar mese" val={eur(mPosMensile)} accent="#a78bfa"/>
          </div>

          {/* Selettore tabella */}
          <div style={{display:"flex",gap:6,marginBottom:6}}>
            {[["incassi","💰 Incassi giorno per giorno"],["cassa","🏦 Cassa e guadagno"]].map(([k,l])=>(
              <button key={k} onClick={()=>setMeseVista(k)}
                style={{flex:1,padding:"9px 6px",borderRadius:8,fontSize:13,fontWeight:800,cursor:"pointer",fontFamily:"inherit",
                  background:meseVista===k?"var(--cp-bg2)":"var(--cp-bg3)",color:meseVista===k?"var(--cp-text)":"var(--cp-text3)",
                  border:`2px solid ${meseVista===k?"#4ade80":"var(--cp-border)"}`}}>{l}</button>
            ))}
          </div>

          {meseVista==="incassi" ? (()=>{
            const giorni = monthRows.filter(x=>isIncassoDay(x.data));
            const tot = giorni.reduce((a,x)=>{ const d=x.data; a.bar+=n(d.bar); a.pos+=n(d.pos_bar); a.risto+=n(d.risto); a.art+=n(d.art_tabacchi); return a; }, {bar:0,pos:0,risto:0,art:0});
            const conRisto = monthRows.some(x=>n(x.data?.risto)!==0);
            const conArt   = monthRows.some(x=>n(x.data?.art_tabacchi)!==0);
            const cols = ["24px","1fr","1fr","1fr", ...(conRisto?["1fr"]:[]), ...(conArt?["1fr"]:[])].join(" ");
            const cella = {textAlign:"right",fontVariantNumeric:"tabular-nums",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"};
            const riga = (key, g, d, stile, onClick) => (
              <div key={key} onClick={onClick}
                style={{display:"grid",gridTemplateColumns:cols,padding:"8px 8px",fontSize:13,borderBottom:"1px solid var(--cp-bg4)",gap:4,cursor:onClick?"pointer":"default",...stile}}>
                <span style={{color:"var(--cp-text3)",fontWeight:800}}>{g}</span>
                <span style={{...cella,color:"#4ade80",fontWeight:800}}>{num(d.bar)}</span>
                <span style={{...cella,color:"#a78bfa"}}>{num(d.pos)}</span>
                <span style={{...cella,color:"var(--cp-text2)"}}>{num(d.bar-d.pos)}</span>
                {conRisto&&<span style={{...cella,color:"#4ade80"}}>{num(d.risto)}</span>}
                {conArt&&<span style={{...cella,color:"#a3e635"}}>{num(d.art)}</span>}
              </div>
            );
            return (
              <div style={{background:"var(--cp-bg3)",borderRadius:12,overflow:"hidden"}}>
                <div style={{display:"grid",gridTemplateColumns:cols,padding:"9px 8px",background:"var(--cp-bg4)",fontSize:11,color:"var(--cp-text3)",fontWeight:900,gap:4}}>
                  <span>G</span><span style={{textAlign:"right"}}>BAR</span><span style={{textAlign:"right"}}>POS</span><span style={{textAlign:"right"}}>CONT.</span>
                  {conRisto&&<span style={{textAlign:"right"}}>RISTO</span>}{conArt&&<span style={{textAlign:"right"}}>ART.TAB</span>}
                </div>
                {monthRows.map(({day:d,data})=>{
                  const ok = isIncassoDay(data);
                  const v = ok ? {bar:n(data.bar),pos:n(data.pos_bar),risto:n(data.risto),art:n(data.art_tabacchi)} : {bar:0,pos:0,risto:0,art:0};
                  return riga(d, d, v, {opacity:ok?1:0.3}, ()=>{setDay(d);setView("day");});
                })}
                {riga("tot", "Σ", tot, {background:"var(--cp-bg4)",fontWeight:900,fontSize:13.5})}
                <div style={{fontSize:11.5,color:"var(--cp-text4)",padding:"6px 8px 8px",lineHeight:1.35}}>
                  BAR = incasso totale del bar (POS compreso) · POS = pagato con carta · CONT. = contanti del bar. Tocca un giorno per aprirlo.
                  {giorni.length>0&&<> Media incasso bar: <b style={{color:"var(--cp-text2)"}}>{eur(tot.bar/giorni.length)}</b> al giorno su {giorni.length} giorni.</>}
                </div>
              </div>
            );
          })() : (
          <div style={{background:"var(--cp-bg3)",borderRadius:12,overflow:"hidden"}}>
            <div style={{display:"grid",gridTemplateColumns:"28px 1fr 1fr 1fr 1fr",padding:"10px 14px",background:"var(--cp-bg4)",fontSize:10.5,color:"var(--cp-text4)",fontWeight:800,letterSpacing:1,gap:6}}>
              <span>G</span><span>MOV.</span><span>SPESE</span><span>GUAD.</span><span>CASSA</span>
            </div>
            {(() => {
              let cumulativo = residuoPrecedente - totVersati;
              return monthRows.map(({day:d,data,calc:c})=>{
                const reale = hasRealData(data);
                if (reale) cumulativo += c.movimento;
                return (
                  <div key={d} onClick={()=>{setDay(d);setView("day");}}
                    style={{display:"grid",gridTemplateColumns:"28px 1fr 1fr 1fr 1fr",padding:"10px 14px",fontSize:13,borderBottom:"1px solid #080e1c",gap:6,cursor:"pointer",opacity:reale?1:0.3}}>
                    <span style={{color:"var(--cp-text3)",fontWeight:800}}>{d}</span>
                    <span style={{color:"#4ade80"}}>{reale?eur(c.movimento):"—"}</span>
                    <span style={{color:"#f87171"}}>{reale?eur(c.spese_cont+c.spese_ele):"—"}</span>
                    <span style={{color:reale?ec(c.guadagno):"var(--cp-text4)",fontWeight:700}}>{reale?eur(c.guadagno):"—"}</span>
                    <span style={{color:reale?ec(cumulativo):"var(--cp-text4)",fontWeight:700}}>{reale?eur(cumulativo):"—"}</span>
                  </div>
                );
              });
            })()}
          </div>
          )}
          <div style={{height:10}}/>
          <ContoMese/>

          {/* Spese mensili per categoria */}
          {mSpeseMensili>0&&(
            <Block title="Spese Mese per Categoria" accent="#f87171">
              {(mSpeseCat.contMerce>0||mSpeseCat.contFisso>0)&&<>
                <div style={{fontSize:11.5,color:"#f87171",fontWeight:700,marginBottom:4}}>💵 CONTANTI</div>
                {mSpeseCat.contMerce>0&&<RRow label="🛒 Merce" val={eur(mSpeseCat.contMerce)} color="var(--cp-text2)"/>}
                {mSpeseCat.contFisso>0&&<RRow label="🏢 Costi fissi" val={eur(mSpeseCat.contFisso)} color="var(--cp-text2)"/>}
                <RRow label="Totale contanti" val={eur(mSpeseCat.contMerce+mSpeseCat.contFisso)} color="#f87171" bold/>
              </>}
              {(mSpeseCat.eleMerce>0||mSpeseCat.eleFisso>0)&&<>
                <div style={{fontSize:11.5,color:"#fb923c",fontWeight:700,margin:"10px 0 4px"}}>💳 ELETTRONICO</div>
                {mSpeseCat.eleMerce>0&&<RRow label="🛒 Merce" val={eur(mSpeseCat.eleMerce)} color="var(--cp-text2)"/>}
                {mSpeseCat.eleFisso>0&&<RRow label="🏢 Costi fissi" val={eur(mSpeseCat.eleFisso)} color="var(--cp-text2)"/>}
                <RRow label="Totale elettronico" val={eur(mSpeseCat.eleMerce+mSpeseCat.eleFisso)} color="#fb923c" bold/>
              </>}
              <div style={{height:4}}/>
              <RRow label="TOTALE SPESE MESE" val={eur(mSpeseMensili)} color="#f87171" bold/>
            </Block>
          )}

        </div>
      )}

      {/* ── VISTA ANNUALE ── */}
      {view==="annual"&&(()=>{
        const annualData = MONTHS.map((mName, mi) => {
          const mDays = dim(year, mi);
          let mov=0, guad=0, versato=0, aggiBar=0, aggiTab=0;
          let spCont=0, spEle=0, spMerceCont=0, spFissoCont=0, spMerceEle=0, spFissoEle=0, spStipCont=0, spStipEle=0;
          for (let d=1; d<=mDays; d++) {
            const dd = all[dk(year,mi,d)];
            if (hasRealData(dd)) {
              const c=calcConta(dd); mov+=c.movimento; guad+=c.guadagno;
              spCont+=c.spese_cont; spEle+=c.spese_ele;
              (dd.spese||[]).forEach(s=>{
                const tipo = tipoSpesa(s);
                if(tipo==="stipendio"){ spStipCont+=n(s.contante); spStipEle+=n(s.elettronico); }
                else if(tipo==="merce"){ spMerceCont+=n(s.contante); spMerceEle+=n(s.elettronico); }
                else              { spFissoCont+=n(s.contante); spFissoEle+=n(s.elettronico); }
              });
            }
          }
          const vers = all[vk(year,mi)]||[];
          versato = vers.reduce((s,v)=>s+n(v.importo),0);
          const aggi = all[mk(year,mi)]||{};
          aggiBar = AGGI_BAR_VOCI.reduce((s,v)=>(aggi[v]||[]).reduce((ss,a)=>ss+n(a.importo),s),0);
          aggiTab = AGGI_TAB_VOCI.reduce((s,v)=>(aggi[v]||[]).reduce((ss,a)=>ss+n(a.importo),s),0);
          const hasData = mov!==0||guad!==0||aggiBar+aggiTab!==0;
          return { mName, mi, mov, guad, versato, aggi:aggiBar+aggiTab, hasData,
            spCont, spEle, spTot:spCont+spEle, spMerceCont, spFissoCont, spMerceEle, spFissoEle, spStipCont, spStipEle };
        });
        const totMov   = annualData.reduce((s,m)=>s+m.mov,0);
        const totGuad  = annualData.reduce((s,m)=>s+m.guad,0);
        const totVers  = annualData.reduce((s,m)=>s+m.versato,0);
        const totAggiA = annualData.reduce((s,m)=>s+m.aggi,0);
        const totSpA   = annualData.reduce((s,m)=>s+m.spTot,0);
        const totSpMerceCont = annualData.reduce((s,m)=>s+m.spMerceCont,0);
        const totSpFissoCont = annualData.reduce((s,m)=>s+m.spFissoCont,0);
        const totSpMerceEle  = annualData.reduce((s,m)=>s+m.spMerceEle,0);
        const totSpFissoEle  = annualData.reduce((s,m)=>s+m.spFissoEle,0);
        const maxMov  = Math.max(...annualData.map(m=>Math.abs(m.mov)),1);
        const maxGuad = Math.max(...annualData.map(m=>Math.abs(m.guad)),1);
        const maxSp   = Math.max(...annualData.map(m=>m.spTot),1);
        return (
          <div style={{padding:"10px 8px"}}>
            <div style={{fontSize:16,fontWeight:800,marginBottom:4}}>📅 Anno {year}</div>
            <div style={{fontSize:12.5,color:"var(--cp-text4)",marginBottom:16}}>Riepilogo tutti i mesi</div>

            {/* KPI annuali */}
            <div style={{display:"flex",flexWrap:"wrap",gap:10,marginBottom:20}}>
              <Stat label="Movimento anno" val={eur(totMov)} accent="#4ade80" big/>
              <Stat label="Guadagno anno" val={eur(totGuad)} accent={totGuad>=0?"#60a5fa":"#f87171"} big/>
              <Stat label="Aggi anno" val={eur(totAggiA)} accent="#fbbf24"/>
              <Stat label="Guad.+Aggi" val={eur(totGuad+totAggiA)} accent={totGuad+totAggiA>=0?"#4ade80":"#f87171"} big/>
              <Stat label="Versato anno" val={eur(totVers)} accent="#f87171"/>
              <Stat label="Spese anno" val={eur(totSpA)} accent="#f87171"/>
            </div>

            {/* Grafico a barre — Movimento */}
            <div style={{background:"var(--cp-bg3)",borderRadius:12,padding:14,marginBottom:14}}>
              <div style={{fontSize:12.5,fontWeight:800,color:"#4ade80",letterSpacing:1,marginBottom:12}}>📊 MOVIMENTO MENSILE</div>
              {annualData.map(({mName,mi,mov,hasData})=>(
                <div key={mi} onClick={()=>{setMonth(mi);setView("month");}}
                  style={{display:"flex",alignItems:"center",gap:8,marginBottom:7,cursor:"pointer"}}>
                  <div style={{width:30,fontSize:11.5,color:"var(--cp-text4)",fontWeight:700,flexShrink:0}}>{mName.slice(0,3)}</div>
                  <div style={{flex:1,background:"var(--cp-bg4)",borderRadius:4,height:20,overflow:"hidden"}}>
                    {hasData&&<div style={{width:`${Math.min(100,Math.abs(mov)/maxMov*100)}%`,height:"100%",
                      background:mov>=0?"#4ade80":"#f87171",borderRadius:4,
                      transition:"width 0.3s",minWidth:2}}/>}
                  </div>
                  <div style={{width:80,textAlign:"right",fontSize:12.5,fontWeight:700,
                    color:hasData?(mov>=0?"#4ade80":"#f87171"):"#334155",flexShrink:0}}>
                    {hasData?eur(mov):"—"}
                  </div>
                </div>
              ))}
            </div>

            {/* Grafico a barre — Guadagno */}
            <div style={{background:"var(--cp-bg3)",borderRadius:12,padding:14,marginBottom:14}}>
              <div style={{fontSize:12.5,fontWeight:800,color:"#60a5fa",letterSpacing:1,marginBottom:12}}>📊 GUADAGNO MENSILE</div>
              {annualData.map(({mName,mi,guad,aggi,hasData})=>(
                <div key={mi} onClick={()=>{setMonth(mi);setView("month");}}
                  style={{display:"flex",alignItems:"center",gap:8,marginBottom:7,cursor:"pointer"}}>
                  <div style={{width:30,fontSize:11.5,color:"var(--cp-text4)",fontWeight:700,flexShrink:0}}>{mName.slice(0,3)}</div>
                  <div style={{flex:1,background:"var(--cp-bg4)",borderRadius:4,height:20,overflow:"hidden",position:"relative"}}>
                    {hasData&&<>
                      <div style={{width:`${Math.min(100,Math.abs(guad)/maxGuad*100)}%`,height:"100%",
                        background:"#60a5fa44",borderRadius:4,position:"absolute"}}/>
                      <div style={{width:`${Math.min(100,Math.abs(guad+aggi)/maxGuad*100)}%`,height:"60%",
                        background:"#4ade8077",borderRadius:4,position:"absolute",top:"20%"}}/>
                    </>}
                  </div>
                  <div style={{width:80,textAlign:"right",fontSize:12.5,fontWeight:700,
                    color:hasData?(guad>=0?"#60a5fa":"#f87171"):"#334155",flexShrink:0}}>
                    {hasData?eur(guad+aggi):"—"}
                  </div>
                </div>
              ))}
              <div style={{fontSize:11.5,color:"var(--cp-text4)",marginTop:6}}>🟦 guadagno · 🟩 guadagno+aggi</div>
            </div>

            {/* Tabella riepilogo mensile */}
            <div style={{background:"var(--cp-bg3)",borderRadius:12,overflow:"hidden",marginBottom:14}}>
              <div style={{display:"grid",gridTemplateColumns:"50px 1fr 1fr 1fr 1fr",
                padding:"10px 12px",background:"var(--cp-bg4)",fontSize:10.5,color:"var(--cp-text4)",fontWeight:800,letterSpacing:1,gap:4}}>
                <span>MESE</span><span>MOV.</span><span>GUAD.</span><span>AGGI</span><span>VERSATO</span>
              </div>
              {annualData.map(({mName,mi,mov,guad,versato,aggi,hasData})=>(
                <div key={mi} onClick={()=>{setMonth(mi);setView("month");}}
                  style={{display:"grid",gridTemplateColumns:"50px 1fr 1fr 1fr 1fr",
                    padding:"10px 12px",fontSize:12.5,borderBottom:"1px solid #080e1c",
                    gap:4,cursor:"pointer",opacity:hasData?1:0.3}}>
                  <span style={{color:"var(--cp-text3)",fontWeight:800}}>{mName.slice(0,3)}</span>
                  <span style={{color:"#4ade80"}}>{hasData?eur(mov):"—"}</span>
                  <span style={{color:hasData?(guad>=0?"#60a5fa":"#f87171"):"var(--cp-text4)",fontWeight:700}}>{hasData?eur(guad):"—"}</span>
                  <span style={{color:"#fbbf24"}}>{hasData&&aggi?eur(aggi):"—"}</span>
                  <span style={{color:"#f87171"}}>{versato?eur(versato):"—"}</span>
                </div>
              ))}
              <div style={{display:"grid",gridTemplateColumns:"50px 1fr 1fr 1fr 1fr",
                padding:"10px 12px",fontSize:12.5,gap:4,background:"var(--cp-bg4)",fontWeight:800}}>
                <span style={{color:"var(--cp-text)"}}>TOT</span>
                <span style={{color:"#4ade80"}}>{eur(totMov)}</span>
                <span style={{color:totGuad>=0?"#60a5fa":"#f87171"}}>{eur(totGuad)}</span>
                <span style={{color:"#fbbf24"}}>{eur(totAggiA)}</span>
                <span style={{color:"#f87171"}}>{eur(totVers)}</span>
              </div>
            </div>
            <div style={{fontSize:12.5,color:"var(--cp-text4)",textAlign:"center"}}>Clicca su un mese per aprirlo</div>

            {/* Grafico spese per mese */}
            {totSpA>0&&(
              <div style={{background:"var(--cp-bg3)",borderRadius:12,border:"1px solid var(--cp-border)",padding:14,marginTop:14}}>
                <div style={{fontSize:12.5,fontWeight:800,color:"#f87171",letterSpacing:1.5,textTransform:"uppercase",marginBottom:12}}>Spese per Mese</div>
                {annualData.map(m=>{
                  if(!m.spTot) return (
                    <div key={m.mi} style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                      <div style={{width:32,fontSize:11.5,color:"var(--cp-text4)",fontWeight:700,flexShrink:0}}>{m.mName.slice(0,3)}</div>
                      <div style={{fontSize:11.5,color:"var(--cp-text4)"}}>—</div>
                    </div>
                  );
                  const pctCont = (m.spCont/maxSp)*100;
                  const pctEle  = (m.spEle/maxSp)*100;
                  return (
                    <div key={m.mi} style={{marginBottom:8}}>
                      <div style={{display:"flex",justifyContent:"space-between",marginBottom:3}}>
                        <span style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:700}}>{m.mName.slice(0,3).toUpperCase()}</span>
                        <span style={{fontSize:12.5,fontWeight:800,color:"#f87171"}}>{eur(m.spTot)}</span>
                      </div>
                      <div style={{background:"var(--cp-bg4)",borderRadius:4,height:12,overflow:"hidden",display:"flex"}}>
                        <div style={{height:"100%",width:`${pctCont}%`,background:"#f87171",borderRadius:"4px 0 0 4px"}}/>
                        <div style={{height:"100%",width:`${pctEle}%`,background:"#fb923c"}}/>
                      </div>
                      <div style={{display:"flex",gap:12,marginTop:2,fontSize:10.5,color:"var(--cp-text4)"}}>
                        {m.spCont>0&&<span style={{color:"#f87171"}}>💵 {eur(m.spCont)}</span>}
                        {m.spEle>0&&<span style={{color:"#fb923c"}}>💳 {eur(m.spEle)}</span>}
                      </div>
                    </div>
                  );
                })}
                <div style={{display:"flex",gap:16,marginTop:8,fontSize:11.5}}>
                  <span style={{color:"#f87171"}}>■ Contanti</span>
                  <span style={{color:"#fb923c"}}>■ Elettronico</span>
                </div>
              </div>
            )}

            {/* Tabella spese annuali per categoria */}
            {totSpA>0&&(
              <div style={{background:"var(--cp-bg3)",borderRadius:12,border:"1px solid var(--cp-border)",padding:14,marginTop:14}}>
                <div style={{fontSize:12.5,fontWeight:800,color:"#f87171",letterSpacing:1.5,textTransform:"uppercase",marginBottom:12}}>Spese Anno per Categoria</div>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10,marginBottom:12}}>
                  <div style={{background:"var(--cp-bg4)",borderRadius:8,padding:10}}>
                    <div style={{fontSize:10.5,color:"#f87171",fontWeight:800,marginBottom:6}}>💵 CONTANTI</div>
                    <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4}}>
                      <span style={{color:"var(--cp-text3)"}}>🛒 Merce</span>
                      <span style={{color:"var(--cp-text)",fontWeight:700}}>{eur(totSpMerceCont)}</span>
                    </div>
                    <div style={{display:"flex",justifyContent:"space-between",fontSize:13}}>
                      <span style={{color:"var(--cp-text3)"}}>🏢 Fissi</span>
                      <span style={{color:"var(--cp-text)",fontWeight:700}}>{eur(totSpFissoCont)}</span>
                    </div>
                    <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginTop:4}}>
                      <span style={{color:"var(--cp-text3)"}}>👤 Stipendi</span>
                      <span style={{color:"var(--cp-text)",fontWeight:700}}>{eur(annualData.reduce((s,m)=>s+m.spStipCont,0))}</span>
                    </div>
                  </div>
                  <div style={{background:"var(--cp-bg4)",borderRadius:8,padding:10}}>
                    <div style={{fontSize:10.5,color:"#fb923c",fontWeight:800,marginBottom:6}}>💳 ELETTRONICO</div>
                    <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginBottom:4}}>
                      <span style={{color:"var(--cp-text3)"}}>🛒 Merce</span>
                      <span style={{color:"var(--cp-text)",fontWeight:700}}>{eur(totSpMerceEle)}</span>
                    </div>
                    <div style={{display:"flex",justifyContent:"space-between",fontSize:13}}>
                      <span style={{color:"var(--cp-text3)"}}>🏢 Fissi</span>
                      <span style={{color:"var(--cp-text)",fontWeight:700}}>{eur(totSpFissoEle)}</span>
                    </div>
                    <div style={{display:"flex",justifyContent:"space-between",fontSize:13,marginTop:4}}>
                      <span style={{color:"var(--cp-text3)"}}>👤 Stipendi</span>
                      <span style={{color:"var(--cp-text)",fontWeight:700}}>{eur(annualData.reduce((s,m)=>s+m.spStipEle,0))}</span>
                    </div>
                  </div>
                </div>
                <div style={{display:"flex",justifyContent:"space-between",padding:"8px 0",borderTop:"1px solid var(--cp-border)",fontSize:13,fontWeight:800}}>
                  <span style={{color:"var(--cp-text)"}}>TOTALE SPESE ANNO</span>
                  <span style={{color:"#f87171"}}>{eur(totSpA)}</span>
                </div>
              </div>
            )}

            {/* PDF anno intero */}
            <button onClick={()=>pdfRiepilogoAnno(all, year)}
              style={{width:"100%",background:"var(--cp-bg2)",color:"#60a5fa",border:"2px solid #1e3a5f",
                borderRadius:10,padding:14,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit",marginTop:14}}>
              📄 Riepilogo PDF — Anno {year} (da stampare o condividere)
            </button>
            {/* Export Excel anno intero */}
            <button onClick={()=>exportExcelAnno(year,all,MONTHS,dim,dk,vk,mk,pk,AGGI_BAR_VOCI,AGGI_TAB_VOCI,aggiLabel,calcDay,n,eur)}
              style={{width:"100%",background:"#052e16",color:"#4ade80",border:"2px solid #166534",
                borderRadius:10,padding:14,fontSize:13,fontWeight:700,cursor:"pointer",
                fontFamily:"inherit",marginTop:14}}>
              📊 Esporta Excel — Anno {year} completo
            </button>
          </div>
        );
      })()}

      {/* ── PANNELLO RICERCA ── */}
      {showSearch&&(()=>{
        const q = searchQuery.toLowerCase().trim();
        // Raccogli tutte le spese e versamenti da tutti i giorni/mesi
        const risultatiSpese = [];
        const risultatiVers  = [];
        Object.keys(all).forEach(key => {
          // Spese giornaliere
          if (key.match(/^\d{4}-\d{2}-\d{2}$/)) {
            const dd = all[key];
            const [y,m,d] = key.split("-").map(Number);
            (dd.spese||[]).forEach((s,i) => {
              const txt = `${s.dove||""} ${s.tipo||""} ${s.nota||""} ${n(s.contante)||""} ${n(s.elettronico)||""}`.toLowerCase();
              if (!q || txt.includes(q)) {
                risultatiSpese.push({
                  data:`${String(d).padStart(2,"0")}/${String(m).padStart(2,"0")}/${y}`,
                  dove:s.dove||"—", tipo:s.tipo||"merce",
                  contante:n(s.contante), elettronico:n(s.elettronico), nota:s.nota||"",
                  key, idx:i
                });
              }
            });
          }
          // Versamenti mensili
          if (key.match(/^versamenti_/)) {
            const parts = key.split("_"); // versamenti_YYYY_M
            const [,yr,mo] = parts;
            (all[key]||[]).forEach((v,i) => {
              const txt = `${v.banca||""} ${v.nota||""} ${n(v.importo)||""} ${v.data||""}`.toLowerCase();
              if (!q || txt.includes(q)) {
                risultatiVers.push({
                  data: v.data || `${MONTHS[+mo]} ${yr}`,
                  banca: v.banca||"—", importo: n(v.importo), nota: v.nota||""
                });
              }
            });
          }
        });

        return (
          <div style={{background:"var(--cp-bg2)",borderBottom:"2px solid #60a5fa",padding:16}}>
            <div style={{fontSize:12.5,color:"#60a5fa",fontWeight:800,letterSpacing:1,marginBottom:10}}>🔍 RICERCA</div>
            <input type="text" value={searchQuery} onChange={e=>setSearchQuery(e.target.value)}
              placeholder="Cerca per fornitore, banca, importo, nota..."
              autoFocus
              style={{width:"100%",background:"var(--cp-inp)",color:"var(--cp-text)",
                border:"1px solid #60a5fa",borderRadius:8,padding:"10px 12px",
                fontSize:14,fontFamily:"inherit",boxSizing:"border-box",marginBottom:12}}/>

            {/* Risultati Spese */}
            <div style={{fontSize:11.5,color:"#f87171",fontWeight:800,letterSpacing:1,marginBottom:6}}>
              📋 SPESE ({risultatiSpese.length})
            </div>
            {risultatiSpese.length===0&&<div style={{fontSize:13,color:"var(--cp-text4)",marginBottom:12}}>Nessuna spesa trovata</div>}
            {risultatiSpese.slice(0,30).map((s,i)=>(
              <div key={i} style={{background:"var(--cp-bg3)",borderRadius:8,padding:"8px 12px",marginBottom:6,
                border:"1px solid var(--cp-border)",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div>
                  <div style={{fontSize:13,fontWeight:700,color:"var(--cp-text)"}}>{s.dove} <span style={{color:"var(--cp-text4)",fontWeight:400}}>({NOME_TIPO[tipoSpesa(s)]})</span></div>
                  <div style={{fontSize:11.5,color:"var(--cp-text4)"}}>{s.data}{s.nota?` — ${s.nota}`:""}</div>
                </div>
                <div style={{textAlign:"right",flexShrink:0,marginLeft:8}}>
                  {s.contante>0&&<div style={{fontSize:13,color:"#f87171",fontWeight:700}}>💵 {eur(s.contante)}</div>}
                  {s.elettronico>0&&<div style={{fontSize:13,color:"#fb923c",fontWeight:700}}>💳 {eur(s.elettronico)}</div>}
                </div>
              </div>
            ))}
            {risultatiSpese.length>30&&<div style={{fontSize:12.5,color:"var(--cp-text4)",marginBottom:8}}>...e altri {risultatiSpese.length-30}. Affina la ricerca.</div>}

            {/* Risultati Versamenti */}
            <div style={{fontSize:11.5,color:"#60a5fa",fontWeight:800,letterSpacing:1,margin:"12px 0 6px"}}>
              🏛️ VERSAMENTI ({risultatiVers.length})
            </div>
            {risultatiVers.length===0&&<div style={{fontSize:13,color:"var(--cp-text4)"}}>Nessun versamento trovato</div>}
            {risultatiVers.slice(0,20).map((v,i)=>(
              <div key={i} style={{background:"var(--cp-bg3)",borderRadius:8,padding:"8px 12px",marginBottom:6,
                border:"1px solid var(--cp-border)",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div>
                  <div style={{fontSize:13,fontWeight:700,color:"var(--cp-text)"}}>{v.banca}</div>
                  <div style={{fontSize:11.5,color:"var(--cp-text4)"}}>{v.data}{v.nota?` — ${v.nota}`:""}</div>
                </div>
                <div style={{fontSize:13,color:"#60a5fa",fontWeight:800,marginLeft:8}}>{eur(v.importo)}</div>
              </div>
            ))}
          </div>
        );
      })()}
      {showSettings&&(
        <div style={{background:"var(--cp-bg2)",borderBottom:"2px solid #60a5fa",padding:16}}>
          <div style={{fontSize:12.5,color:"#60a5fa",fontWeight:800,letterSpacing:1,marginBottom:14}}>⚙️ IMPOSTAZIONI</div>

          {/* Campi opzionali */}
          <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:800,letterSpacing:1,marginBottom:8}}>CAMPI ATTIVI</div>
          <div style={{display:"flex",flexWrap:"wrap",gap:8,marginBottom:16}}>
            {OPTIONAL_FIELDS.map(f=>(
              <button key={f.id} onClick={()=>updSetting(`field_${f.id}`,!fieldOn(f.id))}
                style={{background:fieldOn(f.id)?"#052e16":"var(--cp-bg3)",
                  color:fieldOn(f.id)?"#4ade80":"var(--cp-text4)",
                  border:`1px solid ${fieldOn(f.id)?"#166534":"var(--cp-border)"}`,
                  borderRadius:20,padding:"5px 12px",fontSize:12.5,fontWeight:700,
                  cursor:"pointer",fontFamily:"inherit"}}>
                {fieldOn(f.id)?"✓ ":""}{f.label}
              </button>
            ))}
          </div>

          {/* Tab opzionali */}
          <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:800,letterSpacing:1,marginBottom:8}}>TAB VISIBILI</div>
          <div style={{display:"flex",flexWrap:"wrap",gap:8,marginBottom:8}}>
            {TABS.filter(t=>OPTIONAL_TABS.includes(t.id)).map(t=>(
              <button key={t.id} onClick={()=>updSetting(`tab_${t.id}`,!tabOn(t.id))}
                style={{background:tabOn(t.id)?"#0a1a2a":"var(--cp-bg3)",
                  color:tabOn(t.id)?"#60a5fa":"var(--cp-text4)",
                  border:`1px solid ${tabOn(t.id)?"#1e3a5f":"var(--cp-border)"}`,
                  borderRadius:20,padding:"5px 12px",fontSize:12.5,fontWeight:700,
                  cursor:"pointer",fontFamily:"inherit"}}>
                {tabOn(t.id)?"✓ ":""}{t.label}
              </button>
            ))}
          </div>
          <div style={{fontSize:11.5,color:"var(--cp-text4)",marginBottom:16}}>Incassi e Totali sono sempre visibili</div>

          {/* Punto di partenza della cassa accumulata */}
          <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:800,letterSpacing:1,marginBottom:8}}>CASSA ACCUMULATA — PUNTO DI PARTENZA</div>
          <Row>
            <div style={{flex:"1 1 150px"}}>
              <Lbl c="Conta dal mese"/>
              <select value={cfgStart} onChange={e=>save({...all,cassa_config:{...cassaCfg,start:e.target.value}})}
                style={{width:"100%",background:"var(--cp-inp)",color:"var(--cp-text)",border:"1px solid var(--cp-border)",borderRadius:7,padding:"9px 10px",fontSize:14,fontFamily:"inherit"}}>
                <option value="">Tutto lo storico</option>
                {[now.getFullYear()-1, now.getFullYear(), now.getFullYear()+1].flatMap(y=>MONTHS.map((mn,mi)=>(
                  <option key={`${y}-${mi}`} value={meseKey(y,mi)}>{mn} {y}</option>
                )))}
              </select>
            </div>
            <Fld label="Contante iniziale (€)" val={cassaCfg.iniziale||""} set={v=>save({...all,cassa_config:{...cassaCfg,iniziale:v}})}/>
          </Row>
          <div style={{fontSize:11.5,color:"var(--cp-text4)"}}>I dati di prova dei mesi prima di questa data non vengono contati nella cassa accumulata</div>
        </div>
      )}

      {/* ── VISTA GIORNO ── */}
      {view==="day"&&(
        <>
          <div style={{display:"flex",overflowX:"auto",borderBottom:"1px solid #1e293b",background:"var(--cp-bg)"}}>
            {TABS.filter(t=>!OPTIONAL_TABS.includes(t.id)||tabOn(t.id)).map(t=>(
              <button key={t.id} onClick={()=>setTab(t.id)}
                style={{flex:"0 0 auto",padding:"10px 10px",background:"transparent",color:tab===t.id?"var(--cp-text)":"var(--cp-text3)",border:"none",borderBottom:tab===t.id?"3px solid #4ade80":"3px solid transparent",fontSize:13.5,fontWeight:800,cursor:"pointer",fontFamily:"inherit",whiteSpace:"nowrap"}}>
                {t.label}
              </button>
            ))}
          </div>

          <div style={{padding:"10px 8px"}}>

            {/* ── INCASSI ── */}
            {tab==="incassi"&&<>
              <Block title="Bar e Ristorazione" accent="#4ade80">
                <Row>
                  <Fld label="Bar (€)" val={today.bar} set={v=>upd("bar",v)}/>
                  {fieldOn("risto")&&<Fld label="Ristorante (€)" val={today.risto} set={v=>upd("risto",v)}/>}
                  {fieldOn("pos_bar")&&<Fld label="POS Bar (€)" val={today.pos_bar} set={v=>upd("pos_bar",v)}/>}
                </Row>
                <Row>
                  <Calc label="Bar+Risto contante" val={n(today.bar)+n(today.risto)-n(today.pos_bar)} color="#4ade80"/>
                  {fieldOn("pos_bar")&&<Calc label="POS Bar (solo guadagno)" val={n(today.pos_bar)} color="#a78bfa"/>}
                </Row>
              </Block>
              <Block title="Tabacchi" accent="#fbbf24">
                <Row><Fld label="Venduto (€)" val={today.tab_venduto} set={v=>upd("tab_venduto",v)}/><Fld label="POS Tabacchi (€)" val={today.tab_pos} set={v=>upd("tab_pos",v)}/><Calc label="Rimasti (V−POS)" val={calc.tab_rim} color="#fbbf24"/></Row>
              </Block>
              <Block title="Articoli Tabacchi" accent="#a3e635">
                <Row><Fld label="Incasso Articoli (€)" val={today.art_tabacchi} set={v=>upd("art_tabacchi",v)}/></Row>
                <div style={{fontSize:11.5,color:"var(--cp-text4)",marginBottom:6}}>↑ Entra nel movimento come il Bar</div>
              </Block>
              {fieldOn("dist")&&(
                <Block title="Distributore Sigarette" accent="#f97316">
                  <Row>
                    <Fld label="Prelievo (€)" val={today.dist_prelievo} set={v=>upd("dist_prelievo",v)}/>
                    <div style={{flex:"2 1 200px"}}><Lbl c="Ora e Note"/><Inp val={today.dist_nota} set={v=>upd("dist_nota",v)} type="text" ph="es. 14:30 — prelievo"/></div>
                  </Row>
                <Row>
                  <Fld label="Slot POS (€)" val={today.dist_slot_pos} set={v=>upd("dist_slot_pos",v)}/>
                  <div style={{flex:2,display:"flex",alignItems:"flex-end",paddingBottom:10}}><span style={{fontSize:12.5,color:"var(--cp-text4)"}}>📝 Solo annotazione — non incide sui conti</span></div>
                </Row>
              </Block>
              )}
              <Block title="Arrotondamento" accent="var(--cp-text2)">
                <Row><Fld label="± Arrotondamento (€)" val={today.arrotondamento} set={v=>upd("arrotondamento",v)}/><div style={{flex:2,display:"flex",alignItems:"flex-end",paddingBottom:10}}><span style={{fontSize:12.5,color:"var(--cp-text4)"}}>Valore ± per eliminare i decimali</span></div></Row>
              </Block>
            </>}

            {/* ── GIOCHI ── */}
            {tab==="giochi"&&<>
              {fieldOn("gratta")&&(
                <Block title="Gratta e Vinci" accent="#facc15">
                  <Row><Fld label="Venduto (€)" val={today.gratta_venduto} set={v=>upd("gratta_venduto",v)}/><Fld label="Pagati (€)" val={today.gratta_pagati} set={v=>upd("gratta_pagati",v)}/><Calc label="Rimasti (V−P)" val={calc.gratta_rim} color="#facc15"/></Row>
                </Block>
              )}
              {fieldOn("lotto")&&(
                <Block title="Lotto" accent="#f97316">
                  <Row><Fld label="Venduto (€)" val={today.lotto_venduto} set={v=>upd("lotto_venduto",v)}/><Fld label="Pagati (€)" val={today.lotto_pagati} set={v=>upd("lotto_pagati",v)}/><Calc label="Rimasti (V−P)" val={calc.lotto_rim} color="#f97316"/></Row>
                </Block>
              )}
              <Block title="Altri Giochi e Servizi" accent="#34d399">
                <div style={{fontSize:11.5,color:"var(--cp-text4)",marginBottom:10}}>↓ Inserisci la rimanenza già calcolata — attiva/disattiva i campi dalle ⚙️ Impostazioni</div>
                <Row>
                  {fieldOn("toto")&&<Fld label="Scommesse (€)" val={today.toto} set={v=>upd("toto",v)}/>}
                  {fieldOn("virtual")&&<Fld label="Virtual (€)" val={today.virtual} set={v=>upd("virtual",v)}/>}
                  {fieldOn("lotteria")&&<Fld label="Lotteria Natale" val={today.lotteria} set={v=>upd("lotteria",v)}/>}
                </Row>
                <Row>
                  {fieldOn("lis")&&<Fld label="LIS (€)" val={today.lis} set={v=>upd("lis",v)}/>}
                  {fieldOn("sisal")&&<Fld label="SISAL (€)" val={today.sisal} set={v=>upd("sisal",v)}/>}
                  {fieldOn("valori")&&<Fld label="Valori Bollati (€)" val={today.valori} set={v=>upd("valori",v)}/>}
                </Row>
                {fieldOn("servizi")&&(
                  <Row>
                    <Fld label="Servizi (€)" val={today.servizi} set={v=>upd("servizi",v)} flex="1 1 100%"/>
                  </Row>
                )}
                {!fieldOn("toto")&&!fieldOn("virtual")&&!fieldOn("lotteria")&&!fieldOn("lis")&&!fieldOn("sisal")&&!fieldOn("valori")&&!fieldOn("servizi")&&(
                  <div style={{textAlign:"center",color:"var(--cp-text4)",padding:"16px 0",fontSize:13}}>
                    Tutti i campi disattivati — riattivali dalle ⚙️ Impostazioni
                  </div>
                )}
              </Block>
            </>}

            {/* ── SLOT ── */}
            {tab==="slot"&&<>
              <Block title="Slot Machine" accent="#e879f9">
                <Row>
                  <Fld label="Raccolto (€)" val={today.slot_raccolto} set={v=>upd("slot_raccolto",v)}/>
                  <Fld label="Monete Slot (€)" val={today.slot_monete} set={v=>upd("slot_monete",v)}/>
                  <Fld label="Refill versato (€)" val={today.slot_refill} set={v=>upd("slot_refill",v)}/>
                </Row>
                <Row>
                  <Calc label="Raccolto+Monete (+mov.)" val={n(today.slot_raccolto)+n(today.slot_monete)} color="#4ade80"/>
                  <Calc label="Refill (−mov.)" val={n(today.slot_refill)} color="#f87171"/>
                  <Calc label="Netto Slot" val={n(today.slot_raccolto)+n(today.slot_monete)-n(today.slot_refill)} color="#e879f9"/>
                </Row>
                <div style={{marginTop:4}}>
                  <Lbl c="Note Slot — solo annotazione, non incide sui conti"/>
                  <textarea value={today.slot_note||""} onChange={e=>upd("slot_note",e.target.value)}
                    placeholder="es. Slot 1: €200 ore 15:30, Slot 3: €150 ore 18:00..."
                    style={{width:"100%",background:"var(--cp-bg4)",color:"var(--cp-text)",border:"1px solid #1e293b",borderRadius:7,padding:10,fontSize:13,minHeight:80,boxSizing:"border-box",resize:"vertical",fontFamily:"inherit"}}/>
                </div>
              </Block>
            </>}

            {/* ── CASSA ── */}
            {tab==="cassa"&&<>
              <div style={{background:"var(--cp-bg3)",borderRadius:10,padding:12,marginBottom:14,borderLeft:"4px solid #475569"}}>
                <div style={{fontSize:11.5,color:"var(--cp-text4)",fontWeight:800,letterSpacing:1,marginBottom:6}}>LOGICA PF / MONETE / DEBITI</div>
                <div style={{fontSize:12.5,color:"var(--cp-text3)",lineHeight:1.7}}>
                  <b style={{color:"var(--cp-text)"}}>Ieri</b> = precompilato automaticamente da ieri sera → si <b style={{color:"#4ade80"}}>somma</b><br/>
                  <b style={{color:"var(--cp-text)"}}>Domani</b> = quanto lasci stasera → si <b style={{color:"#f87171"}}>sottrae</b> e va automaticamente come "Ieri" di domani
                </div>
              </div>
              {riprese.length>0&&(
                <button onClick={applicaRiprese}
                  style={{width:"100%",background:"var(--cp-bg2)",color:"#fbbf24",border:"2px solid #fbbf24",borderRadius:10,padding:12,fontSize:13.5,fontWeight:800,cursor:"pointer",fontFamily:"inherit",marginBottom:10,lineHeight:1.4}}>
                  ↩︎ Riprendi quanto lasciato: {riprese.map(r=>`${r.nome} ${eur(r.val)} (dal ${r.data})`).join(" · ")}
                </button>
              )}
              {[
                {title:"Portafoglio (PF)",accent:"#60a5fa",fIeri:"pf_ieri",fDom:"pf_domani",diff:calc.pf_diff},
                {title:"Monete Extra",accent:"#fbbf24",fIeri:"monete_oggi",fDom:"monete_domani",diff:calc.monete_diff},
              ].map(c=>(
                <Block key={c.title} title={c.title} accent={c.accent}>
                  <Row>
                    <Fld label="Ieri (precompilato)" val={today[c.fIeri]} set={v=>upd(c.fIeri,v)}/>
                    <Fld label="Domani (lascio stasera)" val={today[c.fDom]} set={v=>upd(c.fDom,v)}/>
                    <Calc label="Impatto movimento" val={c.diff} color={c.diff>=0?"#4ade80":"#f87171"}/>
                  </Row>
                  <div style={{fontSize:11.5,color:"var(--cp-text4)",marginBottom:6}}>
                    ↑ "Ieri" è precompilato automaticamente ma puoi modificarlo se necessario
                  </div>
                </Block>
              ))}
              {/* Debiti clienti — slot che sottrae/aggiunge movimento */}
              <Block title="Debiti Clienti" accent="#f87171">
                <Row>
                  <Fld label="Ieri (precompilato)" val={today.debiti_oggi} set={v=>upd("debiti_oggi",v)}/>
                  <Fld label="Domani (aggiorna)" val={today.debiti_domani} set={v=>upd("debiti_domani",v)}/>
                  <Calc label="Impatto movimento" val={calc.debiti_diff} color={calc.debiti_diff>=0?"#4ade80":"#f87171"}/>
                </Row>
                <div style={{fontSize:11.5,color:"var(--cp-text4)",marginBottom:12}}>
                  ↑ "Ieri" precompilato da ieri — "Domani" si porta al giorno dopo
                </div>

                {/* Lista debiti — solo anagrafica, non entra nei calcoli */}
                {(()=>{
                  const debiti = all[dbk()] || [];
                  const totAperti = debiti.filter(d=>!d.pagato).reduce((s,d)=>s+n(d.importo),0);
                  const saveDebiti = (lista) => { const u={...all,[dbk()]:lista}; setAll(u); persist(u); };
                  const addDebito = () => saveDebiti([...debiti,{nome:"",importo:"",data:new Date().toLocaleDateString("it-IT"),pagato:false,dataPagato:""}]);
                  const updDebito = (i,f,v) => { const d=[...debiti]; d[i]={...d[i],[f]:v}; saveDebiti(d); };
                  const delDebito = (i) => saveDebiti(debiti.filter((_,j)=>j!==i));
                  const flagPagato = (i) => {
                    const d=[...debiti];
                    d[i]={...d[i],pagato:!d[i].pagato,dataPagato:!d[i].pagato?new Date().toLocaleDateString("it-IT"):""};
                    saveDebiti(d);
                  };
                  return (<>
                    <div style={{borderTop:"1px solid #1e293b",paddingTop:12,marginTop:4}}>
                      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
                        <span style={{fontSize:11.5,color:"#f87171",fontWeight:800,letterSpacing:1}}>REGISTRO DEBITI</span>
                        <span style={{fontSize:13,color:"#f87171",fontWeight:800}}>Totale aperto: {eur(totAperti)}</span>
                      </div>
                      {debiti.length===0&&(
                        <div style={{textAlign:"center",color:"var(--cp-text4)",padding:"16px 0",fontSize:13}}>Nessun debito registrato</div>
                      )}
                      {debiti.map((d,i)=>(
                        <div key={i} style={{background:"var(--cp-bg4)",borderRadius:10,
                          borderLeft:`3px solid ${d.pagato?"#4ade80":"#f87171"}`,
                          padding:12,marginBottom:8,opacity:d.pagato?0.55:1}}>
                          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                            <span style={{fontSize:11.5,fontWeight:800,color:d.pagato?"#4ade80":"#f87171"}}>
                              {d.pagato?"✅ PAGATO":"🔴 APERTO"}
                            </span>
                            <div style={{display:"flex",gap:6}}>
                              <button onClick={()=>flagPagato(i)}
                                style={{background:d.pagato?"#052e16":"#450a0a",color:d.pagato?"#4ade80":"#f87171",
                                  border:"none",borderRadius:5,padding:"3px 9px",fontSize:12.5,cursor:"pointer",fontFamily:"inherit",fontWeight:700}}>
                                {d.pagato?"↩ Riapri":"✓ Pagato"}
                              </button>
                              <button onClick={()=>delDebito(i)}
                                style={{background:"var(--cp-border)",color:"var(--cp-text3)",border:"none",borderRadius:5,padding:"3px 7px",fontSize:12.5,cursor:"pointer"}}>✕</button>
                            </div>
                          </div>
                          <Row>
                            <div style={{flex:"2 1 130px"}}><Lbl c="Nome"/><Inp val={d.nome} set={v=>updDebito(i,"nome",v)} type="text" ph="Nome cliente"/></div>
                            <Fld label="Importo €" val={d.importo} set={v=>updDebito(i,"importo",v)}/>
                            <div style={{flex:"1 1 90px"}}><Lbl c="Data"/><Inp val={d.data} set={v=>updDebito(i,"data",v)} type="text" ph="gg/mm/aa"/></div>
                          </Row>
                          {d.pagato&&d.dataPagato&&<div style={{fontSize:11.5,color:"#4ade80",marginTop:4}}>Pagato il: {d.dataPagato}</div>}
                        </div>
                      ))}
                      <button onClick={addDebito}
                        style={{width:"100%",background:"#1a0505",color:"#f87171",border:"2px dashed #7f1d1d",
                          borderRadius:8,padding:11,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit",marginTop:4}}>
                        + Aggiungi debito
                      </button>
                    </div>
                  </>);
                })()}
              </Block>
            </>}

            {/* ── SPESE ── */}
            {tab==="spese"&&<>
              <div style={{display:"flex",flexWrap:"wrap",gap:10,marginBottom:14}}>
                <Stat label="Contanti (−mov.)" val={eur(calc.spese_cont)} accent="#f87171"/>
                <Stat label="Elettronico (−guad.)" val={eur(calc.spese_ele)} accent="#fb923c"/>
                <Stat label="Totale spese" val={eur(calc.spese_tot)} accent="#f87171" big/>
              </div>
              {(today.spese||[]).map((sp,i)=>(
                <div key={i} style={{background:"var(--cp-bg3)",borderRadius:12,borderLeft:"4px solid #f87171",padding:14,marginBottom:10}}>
                  <div style={{display:"flex",justifyContent:"space-between",marginBottom:10}}>
                    <span style={{fontSize:11.5,color:"#f87171",fontWeight:800,letterSpacing:1}}>SPESA #{i+1}</span>
                    <button onClick={()=>delSpesa(i)} style={{background:"#450a0a",color:"#f87171",border:"none",borderRadius:6,padding:"3px 10px",fontSize:12.5,cursor:"pointer",fontFamily:"inherit"}}>✕</button>
                  </div>
                  <Row>
                    <div style={{flex:"2 1 160px"}}><Lbl c="Fornitore / Dove"/><Inp val={sp.dove} set={v=>updSpesa(i,"dove",v)} type="text" ph="es. LEKKERLAND, AFFITTO..."/></div>
                    <div style={{flex:"1 1 110px"}}>
                      <Lbl c="Tipo"/>
                      <select value={sp.tipo} onChange={e=>updSpesa(i,"tipo",e.target.value)}
                        style={{width:"100%",background:"var(--cp-bg4)",color:"var(--cp-text)",border:"1px solid #1e293b",padding:"9px 10px",borderRadius:7,fontSize:13,fontFamily:"inherit"}}>
                        <option value="merce">🛒 Merce</option>
                        <option value="fisso">🏢 Costo Fisso</option>
                        {sp.tipo==="stipendio"&&<option value="stipendio">👤 Stipendio</option>}
                      </select>
                    </div>
                  </Row>
                  <Row>
                    <Fld label="Contante (€) — toglie da mov." val={sp.contante} set={v=>updSpesa(i,"contante",v)}/>
                    <Fld label="Elettronico (€) — solo guad." val={sp.elettronico} set={v=>updSpesa(i,"elettronico",v)}/>
                  </Row>
                  <div><Lbl c="Dettaglio / Nota"/><Inp val={sp.nota} set={v=>updSpesa(i,"nota",v)} type="text" ph="es. SDM 230€, GALBANI 49€..."/></div>
                </div>
              ))}
              <button onClick={addSpesa} style={{width:"100%",background:"#1a0a0a",color:"#f87171",border:"1px dashed #7f1d1d",borderRadius:10,padding:14,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>+ Aggiungi Spesa</button>
            </>}

            {/* ── VERSAMENTI ── */}
            {tab==="versamenti"&&<>
              <div style={{display:"flex",flexWrap:"wrap",gap:10,marginBottom:14}}>
                <Stat label="Mov. accumulato (fino ad oggi)" val={eur(cassaOggi+totVersati)} accent="#60a5fa" big/>
                <Stat label="Totale versato" val={eur(totVersati)} accent="#f87171"/>
                <Stat label="Cassa residua" val={eur(cassaOggi)} accent={cassaOggi>=0?"#4ade80":"#f87171"} big/>
              </div>
              <div style={{background:"var(--cp-bg3)",borderRadius:10,padding:12,marginBottom:14,borderLeft:"4px solid #60a5fa"}}>
                <div style={{fontSize:11.5,color:"var(--cp-text4)",fontWeight:800,letterSpacing:1,marginBottom:4}}>COME FUNZIONA</div>
                <div style={{fontSize:12.5,color:"var(--cp-text3)",lineHeight:1.7}}>
                  La cassa accumula i movimenti giornalieri dal mese precedente.<br/>
                  Ogni versamento in banca/cassa si <b style={{color:"#f87171"}}>sottrae</b> dal totale accumulato.<br/>
                  Il residuo si porta automaticamente al mese successivo.
                </div>
              </div>
              {versamenti.map((v,i)=>(
                <div key={i} style={{background:"var(--cp-bg3)",borderRadius:12,borderLeft:"4px solid #60a5fa",padding:14,marginBottom:10}}>
                  <div style={{display:"flex",justifyContent:"space-between",marginBottom:10}}>
                    <span style={{fontSize:11.5,color:"#60a5fa",fontWeight:800,letterSpacing:1}}>VERSAMENTO #{i+1}</span>
                    <button onClick={()=>delVersamento(i)} style={{background:"var(--cp-bg2)",color:"#60a5fa",border:"none",borderRadius:6,padding:"3px 10px",fontSize:12.5,cursor:"pointer",fontFamily:"inherit"}}>✕</button>
                  </div>
                  <Row>
                    <Fld label="Importo versato (€)" val={v.importo} set={val=>updVersamento(i,"importo",val)}/>
                    <Fld label="Data" val={v.data} set={val=>updVersamento(i,"data",val)} type="text" flex="1 1 130px"/>
                  </Row>
                  <div><Lbl c="Note (es. versamento BCC, bonifico...)"/><Inp val={v.nota} set={val=>updVersamento(i,"nota",val)} type="text" ph="es. Versamento BCC €5000 — sportello"/></div>
                </div>
              ))}
              <button onClick={addVersamento} style={{width:"100%",background:"var(--cp-bg2)",color:"#60a5fa",border:"1px dashed #1e3a5f",borderRadius:10,padding:14,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>+ Aggiungi Versamento</button>
            </>}

            {/* ── AGGI ── */}
            {tab==="aggi"&&<>
              <div style={{fontSize:12.5,color:"var(--cp-text4)",marginBottom:14,lineHeight:1.6}}>Aggi di <b style={{color:"var(--cp-text)"}}>{MONTHS[month]} {year}</b> — aggiungi una riga per ogni accredito ricevuto.</div>
              {[
                {title:"Aggi Bar",accent:"#4ade80",voci:AGGI_BAR_VOCI,totale:totAggiBar,rowColor:"#a3e635"},
                {title:"Aggi Tabacchi",accent:"#fb923c",voci:AGGI_TAB_VOCI,totale:totAggiTab,rowColor:"#fdba74"},
              ].map(gruppo=>(
                <Block key={gruppo.title} title={gruppo.title} accent={gruppo.accent}>
                  <div style={{display:"flex",justifyContent:"space-between",marginBottom:12}}>
                    <span style={{fontSize:12.5,color:"var(--cp-text3)"}}>Totale</span>
                    <span style={{fontSize:16,fontWeight:800,color:gruppo.accent}}>{eur(gruppo.totale)}</span>
                  </div>
                  {gruppo.voci.filter(v=>!aggiNascoste.includes(v) || totAggio(v)!==0).map(voce=>{
                    const righe = aggi[voce]||[emptyAggio()];
                    const unicaVuota = righe.length===1 && !n(righe[0].importo) && !String(righe[0].periodo||"").trim();
                    return (
                    <div key={voce} style={{marginBottom:14}}>
                      <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                        <div style={{fontSize:12.5,fontWeight:800,color:gruppo.rowColor}}>
                          {aggiLabel(voce)} <span style={{color:gruppo.accent,fontWeight:400,marginLeft:6}}>{eur(totAggio(voce))}</span>
                        </div>
                        {totAggio(voce)===0&&(
                          <button onClick={()=>nascondiVoce(voce)} title="Nascondi questa voce se non la usi"
                            style={{marginLeft:"auto",background:"transparent",color:"var(--cp-text3)",border:"1px solid var(--cp-border)",borderRadius:6,padding:"3px 9px",fontSize:12,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>✕ Non la uso</button>
                        )}
                      </div>
                      {righe.map((ag,i)=>(
                        <div key={i} style={{display:"flex",gap:8,alignItems:"flex-end",marginBottom:6}}>
                          <div style={{flex:"1 1 90px"}}>{i===0&&<Lbl c="Importo (€)"/>}<Inp val={ag.importo} set={v=>updAggio(voce,i,"importo",v)}/></div>
                          <div style={{flex:"2 1 150px"}}>{i===0&&<Lbl c="Periodo"/>}<Inp val={ag.periodo} set={v=>updAggio(voce,i,"periodo",v)} type="text" ph="es. 01/09 - 07/09"/></div>
                          {!unicaVuota&&<button onClick={()=>delAggio(voce,i)} title="Cancella questo accredito" style={{background:"var(--cp-bg4)",color:"#f87171",border:"1px solid var(--cp-border)",borderRadius:6,padding:"9px 10px",fontSize:12.5,cursor:"pointer",fontFamily:"inherit",flexShrink:0}}>✕</button>}
                        </div>
                      ))}
                      <button onClick={()=>addAggio(voce)} style={{background:"transparent",color:gruppo.accent,border:`1px dashed ${gruppo.accent}44`,borderRadius:7,padding:"5px 12px",fontSize:12.5,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>+ accredito</button>
                    </div>
                  );})}
                  {gruppo.voci.some(v=>aggiNascoste.includes(v) && totAggio(v)===0)&&(
                    <div style={{borderTop:"1px solid var(--cp-border)",paddingTop:8,marginBottom:6}}>
                      <div style={{fontSize:11.5,color:"var(--cp-text3)",fontWeight:800,marginBottom:6}}>VOCI NASCOSTE — tocca per rimetterle</div>
                      <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
                        {gruppo.voci.filter(v=>aggiNascoste.includes(v) && totAggio(v)===0).map(v=>(
                          <button key={v} onClick={()=>mostraVoce(v)}
                            style={{background:"var(--cp-bg4)",color:"var(--cp-text2)",border:"1px dashed var(--cp-border2)",borderRadius:20,padding:"5px 12px",fontSize:12.5,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>+ {aggiLabel(v)}</button>
                        ))}
                      </div>
                    </div>
                  )}
                </Block>
              ))}
            </>}


            {/* ── PERSONALE ── */}
            {tab==="personale"&&<>

              {/* LISTA DIPENDENTI */}
              {selDip===null&&<>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
                  <div style={{fontSize:13,color:"var(--cp-text4)"}}>{MONTHS[month]} {year}</div>
                  <div style={{display:"flex",gap:6}}>
                    {(personale.dipendenti||[]).length>0&&(
                      <button onClick={()=>stampaOrari((personale.dipendenti||[]).map((_,i)=>i), personale, year, month, MONTHS)}
                        style={{background:"var(--cp-bg2)",color:"var(--cp-text2)",border:"1px solid var(--cp-border)",borderRadius:8,padding:"7px 10px",fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>🖨️ Stampa</button>
                    )}
                    {(personale.dipendenti||[]).length>0&&(
                      <button onClick={()=>pdfOrari((personale.dipendenti||[]).map((_,i)=>i), personale, year, month, MONTHS)}
                        style={{background:"var(--cp-bg2)",color:"#60a5fa",border:"1px solid #1e3a5f",borderRadius:8,padding:"7px 10px",fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>📤 PDF</button>
                    )}
                    <button onClick={addDipendente} style={{background:"var(--cp-bg2)",color:"#60a5fa",border:"1px solid #1e3a5f",borderRadius:8,padding:"7px 14px",fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>+ Dipendente</button>
                  </div>
                </div>

                {(personale.dipendenti||[]).length===0&&(
                  <div style={{textAlign:"center",color:"var(--cp-text4)",padding:60,fontSize:13}}>Nessun dipendente.<br/>Clicca "+ Dipendente" per iniziare.</div>
                )}

                {(personale.dipendenti||[]).map((dip,i)=>{
                  const mens = calcMensile(i);
                  const hasProm = promemoria.some(p=>p.testo===`Stipendio ${dip.nome}`);
                  return (
                    <div key={i} onClick={()=>setSelDip(i)}
                      style={{background:"var(--cp-bg3)",borderRadius:12,borderLeft:"4px solid #60a5fa",padding:14,marginBottom:10,cursor:"pointer",display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                      <div>
                        <div style={{fontSize:14,fontWeight:800,color:"var(--cp-text)",marginBottom:4}}>
                          {hasProm&&<span style={{color:"#f97316",marginRight:6}}>⚠️</span>}
                          {dip.nome||`Dipendente #${i+1}`}
                        </div>
                        <div style={{fontSize:12.5,color:"var(--cp-text3)"}}>
                          Stipendio: {dip.stipendio?`€${dip.stipendio}`:"—"} · Ore: {dip.ore_mensili||"—"}h/mese
                        </div>
                        <div style={{fontSize:12.5,color:"var(--cp-text3)",marginTop:2}}>
                          Ore lavorate: <b style={{color:"#4ade80"}}>{fmtOre(mens.ore)}</b> · Maturato: <b style={{color:"#60a5fa"}}>{eur(mens.totale)}</b>
                          {(()=>{ const pg=pagamentiDip(all,dipId(dip,i),year,month).tot, r=Math.round((mens.totale-pg)*100)/100;
                            return pg>0&&<div style={{marginTop:2}}>Pagato: <b style={{color:"#4ade80"}}>{eur(pg)}</b>{r>0?<> · Resta: <b style={{color:"#f97316"}}>{eur(r)}</b></>:" ✅"}</div>; })()}
                        </div>
                        {dip.data_pagamento&&<div style={{fontSize:12.5,color:"#f97316",marginTop:2}}>Pagamento: {dip.data_pagamento}</div>}
                      </div>
                      <div style={{fontSize:20,color:"var(--cp-text4)"}}>›</div>
                    </div>
                  );
                })}
              </>}

              {/* DETTAGLIO DIPENDENTE */}
              {selDip!==null&&(()=>{
                const dip = (personale.dipendenti||[])[selDip];
                if (!dip) { setSelDip(null); return null; }
                const mens = calcMensile(selDip);
                const tariffa = oreContratto(dip.ore_mensili)>0 ? n(dip.stipendio)/oreContratto(dip.ore_mensili) : 0;
                return (<>
                  {/* Header con freccia back */}
                  <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:16}}>
                    <button onClick={()=>setSelDip(null)} style={{background:"var(--cp-border)",color:"var(--cp-text)",border:"none",borderRadius:8,padding:"8px 14px",fontSize:14,cursor:"pointer",fontFamily:"inherit",fontWeight:700}}>← Torna</button>
                    <div>
                      <div style={{fontSize:15,fontWeight:800,color:"var(--cp-text)"}}>{dip.nome||`Dipendente #${selDip+1}`}</div>
                      <div style={{fontSize:11.5,color:"var(--cp-text3)"}}>Tariffa: {eur(tariffa)}/ora</div>
                    </div>
                    <button onClick={()=>stampaOrari([selDip], personale, year, month, MONTHS)}
                      style={{marginLeft:"auto",background:"var(--cp-bg2)",color:"var(--cp-text2)",border:"1px solid var(--cp-border)",borderRadius:6,padding:"5px 10px",fontSize:12.5,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>🖨️ Stampa</button>
                    <button onClick={()=>pdfOrari([selDip], personale, year, month, MONTHS)}
                      style={{background:"var(--cp-bg2)",color:"#60a5fa",border:"1px solid #1e3a5f",borderRadius:6,padding:"5px 10px",fontSize:12.5,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>📤 PDF</button>
                    <button onClick={()=>setConfirmDelDip(selDip)}
                      style={{background:"#1a0a0a",color:"#f87171",border:"none",borderRadius:6,padding:"5px 10px",fontSize:12.5,cursor:"pointer",fontFamily:"inherit"}}>✕ Rimuovi</button>
                  </div>

                  {/* Modal conferma cancellazione */}
                  {confirmDelDip===selDip&&(
                    <div style={{background:"#1a0505",border:"2px solid #7f1d1d",borderRadius:12,padding:16,marginBottom:16}}>
                      <div style={{fontSize:13,color:"#f87171",fontWeight:700,marginBottom:8}}>
                        ⚠️ Rimuovere {dip.nome||`Dipendente #${selDip+1}`}?
                      </div>
                      <div style={{fontSize:12.5,color:"var(--cp-text2)",marginBottom:14}}>
                        Verranno rimossi anche i dati contrattuali e il PIN. Le presenze salvate rimarranno nei dati storici.
                      </div>
                      <div style={{display:"flex",gap:8}}>
                        <button onClick={()=>{
                          removeDipIdxPIN(dipId(dip,selDip));
                          delDipendente(selDip);
                          setSelDip(null);
                          setConfirmDelDip(null);
                        }} style={{flex:1,background:"#7f1d1d",color:"#fca5a5",border:"none",borderRadius:8,padding:11,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                          ✕ Sì, rimuovi
                        </button>
                        <button onClick={()=>setConfirmDelDip(null)}
                          style={{flex:1,background:"var(--cp-border)",color:"var(--cp-text2)",border:"none",borderRadius:8,padding:11,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
                          Annulla
                        </button>
                      </div>
                    </div>
                  )}

                  {/* PIN DIPENDENTE */}
                  <Block title="Accesso Dipendente" accent="#60a5fa">
                    <div style={{fontSize:12.5,color:"var(--cp-text3)",marginBottom:10}}>
                      {hasDipIdxPIN(dipId(dip,selDip))
                        ? `PIN attivo — ${dip.nome||"questo dipendente"} può accedere all'area presenze.`
                        : `Nessun PIN — ${dip.nome||"questo dipendente"} non può ancora accedere.`}
                    </div>
                    <div style={{display:"flex",gap:8}}>
                      <button onClick={()=>{ setPinModeTarget(dipId(dip,selDip)); setPinMode("setup_dip_idx"); }}
                        style={{flex:1,background:"var(--cp-bg2)",color:"#60a5fa",border:"1px solid #1e3a5f",
                          borderRadius:8,padding:10,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                        {hasDipIdxPIN(dipId(dip,selDip)) ? "🔄 Cambia PIN" : "🔒 Imposta PIN"}
                      </button>
                      {hasDipIdxPIN(dipId(dip,selDip))&&(
                        <button onClick={()=>setConfirmRemPinDip(selDip)}
                          style={{flex:1,background:"#1a0a0a",color:"#f87171",border:"1px solid #7f1d1d",
                            borderRadius:8,padding:10,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                          ✕ Rimuovi PIN
                        </button>
                      )}
                    </div>
                    {confirmRemPinDip===selDip&&(
                      <div style={{background:"#1a0505",border:"1px solid #7f1d1d",borderRadius:10,padding:12,marginTop:10}}>
                        <div style={{fontSize:13,color:"#f87171",marginBottom:10}}>Rimuovere il PIN di {dip.nome}? Non potrà più accedere.</div>
                        <div style={{display:"flex",gap:8}}>
                          <button onClick={()=>{ removeDipIdxPIN(dipId(dip,selDip)); setConfirmRemPinDip(null); }}
                            style={{flex:1,background:"#7f1d1d",color:"#fca5a5",border:"none",borderRadius:7,padding:9,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>Sì, rimuovi</button>
                          <button onClick={()=>setConfirmRemPinDip(null)}
                            style={{flex:1,background:"var(--cp-border)",color:"var(--cp-text2)",border:"none",borderRadius:7,padding:9,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>Annulla</button>
                        </div>
                      </div>
                    )}
                    <div style={{fontSize:11.5,color:"var(--cp-text4)",marginTop:8}}>
                      Il PIN è a 6 cifre. Se lo dimentica, reimpostalo da qui.
                    </div>
                  </Block>

                  {/* DATI CONTRATTUALI */}
                  <Block title="Dati Contrattuali" accent="#60a5fa">
                    <Row>
                      <Fld label="Nome" val={dip.nome} set={v=>updDipendente(selDip,"nome",v)} type="text" flex="2 1 140px"/>
                      <div style={{flex:"1 1 120px"}}>
                        <Lbl c="Ruolo"/>
                        <select value={dip.ruolo||"bar"} onChange={e=>updDipendente(selDip,"ruolo",e.target.value)}
                          style={{width:"100%",background:"var(--cp-inp)",color:"var(--cp-text)",border:"1px solid var(--cp-border)",padding:"9px 10px",borderRadius:7,fontSize:13,fontFamily:"inherit"}}>
                          <option value="bar">🍺 Bar</option>
                          <option value="risto">🍽️ Ristorazione</option>
                        </select>
                      </div>
                    </Row>
                    <Row>
                      <Fld label="Stipendio base (€)" val={dip.stipendio} set={v=>updDipendente(selDip,"stipendio",v)}/>
                      {(dip.ruolo||"bar")==="bar"
                        ? <Fld label="Ore mensili" val={dip.ore_mensili} set={v=>updDipendente(selDip,"ore_mensili",v)}/>
                        : <Fld label="Turni mensili totali" val={dip.turni_mensili} set={v=>updDipendente(selDip,"turni_mensili",v)}/>
                      }
                    </Row>
                    {(dip.ruolo||"bar")==="bar"&&oreContratto(dip.ore_mensili)>0&&(
                      <div style={{fontSize:12.5,color:"var(--cp-text3)",marginBottom:8}}>
                        Compenso orario: <b style={{color:"#60a5fa"}}>{eur(n(dip.stipendio)/oreContratto(dip.ore_mensili))}/ora</b>
                      </div>
                    )}
                    {(dip.ruolo||"bar")==="risto"&&n(dip.turni_mensili)>0&&(
                      <div style={{fontSize:12.5,color:"var(--cp-text3)",marginBottom:8}}>
                        Compenso turno: <b style={{color:"#60a5fa"}}>{eur(n(dip.stipendio)/n(dip.turni_mensili))}/turno</b>
                      </div>
                    )}
                    <Row>
                      <Fld label="Data pagamento (gg/mm/aaaa)" val={dip.data_pagamento||""} set={v=>updDipendente(selDip,"data_pagamento",v)} type="text" flex="2 1 180px"/>
                    </Row>
                  </Block>

                  {/* RIEPILOGO MESE */}
                  <Block title={"Riepilogo "+MONTHS[month]+" "+year} accent="#4ade80">
                    {(dip.ruolo||"bar")==="bar" ? (<>
                      <RRow label="Ore lavorate" val={fmtOre(mens.ore)+(oreContratto(dip.ore_mensili)>0?` su ${oreContratto(dip.ore_mensili)}h`:"")} color="#4ade80"/>
                      {oreContratto(dip.ore_mensili)<=0&&<div style={{fontSize:12.5,color:"#f87171",fontWeight:700,padding:"4px 0"}}>⚠️ Inserisci le "Ore mensili" da contratto: senza, la paga oraria non si può calcolare.</div>}
                      <RRow label="Compenso orario" val={eur(mens.compensoUnitario)+"/ora"} color="#60a5fa"/>
                      <RRow label="Paga ordinaria" val={eur(mens.paga)} color="#4ade80"/>
                    </>) : (<>
                      <RRow label={`Turni raggiunti`} val={`${mens.turni} / ${mens.turniTot}`} color="#4ade80"/>
                      {mens.ore>0&&<RRow label="Ore lavorate (solo informative)" val={fmtOre(mens.ore)} color="var(--cp-text2)"/>}
                      <div style={{background:"var(--cp-bg4)",borderRadius:8,padding:"6px 10px",margin:"6px 0"}}>
                        <div style={{fontSize:11.5,color:"var(--cp-text3)",marginBottom:4}}>PROGRESSO TURNI</div>
                        <div style={{background:"var(--cp-border)",borderRadius:4,height:8,overflow:"hidden"}}>
                          <div style={{height:"100%",width:`${mens.turniTot>0?Math.min(100,(mens.turni/mens.turniTot)*100):0}%`,background:"#4ade80",borderRadius:4}}/>
                        </div>
                        <div style={{fontSize:11.5,color:"#4ade80",marginTop:3,textAlign:"right"}}>{mens.turniTot>0?Math.round((mens.turni/mens.turniTot)*100):0}%</div>
                      </div>
                      <RRow label="Compenso turno" val={eur(mens.compensoUnitario)+"/turno"} color="#60a5fa"/>
                      <RRow label="Paga raggiunta" val={eur(mens.paga)} color="#4ade80"/>
                    </>)}
                    <RRow label="Straordinari" val={eur(mens.straordinari)} color="#fbbf24"/>
                    <RRow label="− Anticipi" val={eur(-mens.anticipi)} color="#f87171"/>
                    <div style={{height:4}}/>
                    <RRow label="TOTALE MATURATO" val={eur(mens.totale)} color="#60a5fa" bold/>
                  </Block>

                  <PagaStipendio key={`${dipId(dip,selDip)}_${year}_${month}`} totale={mens.totale} pag={pagamentiDip(all,dipId(dip,selDip),year,month)}
                    mese={`${MONTHS[month]} ${year}`} onPaga={x=>addPagamentoDip(selDip,x)} onElimina={delPagamentoDip}/>

                  {/* PRESENZE GIORNALIERE */}
                  <Block title="Presenze Giornaliere" accent="#a78bfa">
                    {(()=>{
                      const totalDays = dim(year,month);
                      const now2 = new Date();
                      const isCurrentMonth = month===now2.getMonth()&&year===now2.getFullYear();
                      const todayD = isCurrentMonth ? now2.getDate() : null;
                      // Ordine: oggi → passati decrescenti → futuri crescenti
                      const order = [];
                      if (todayD) order.push(todayD);
                      for (let x = (todayD||totalDays)-1; x >= 1; x--) order.push(x);
                      if (todayD) for (let x = todayD+1; x <= totalDays; x++) order.push(x);
                      else for (let x = totalDays; x >= 1; x--) order.push(x);
                      return order;
                    })().map((d,gi)=>{
                      const p = getPresenza(selDip,d);
                      const ore = oreGiorno(p);
                      const wd = new Date(year,month,d).toLocaleDateString("it-IT",{weekday:"short"});
                      const isRisto = (dip.ruolo||"bar")==="risto";
                      const isToday2 = d===new Date().getDate()&&month===new Date().getMonth()&&year===new Date().getFullYear();
                      return (
                        <div key={d} style={{background:"var(--cp-bg4)",borderRadius:8,padding:10,marginBottom:8,
                          borderLeft:`3px solid ${isToday2?"#60a5fa":TIPO_COLOR[p.tipo]||"var(--cp-border)"}`,
                          border:"1px solid var(--cp-border)",borderLeftWidth:3,
                          borderLeftColor:isToday2?"#60a5fa":TIPO_COLOR[p.tipo]||"var(--cp-border)"}}>
                          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                            <span style={{fontSize:13,fontWeight:800,color:isToday2?"#60a5fa":"var(--cp-text)"}}>
                              {wd} {d}{isToday2?" 📍 OGGI":""}
                            </span>
                            {!isRisto&&(
                              <select value={p.tipo||"lavoro"} onChange={e=>updPresenza(selDip,d,"tipo",e.target.value)}
                                style={{background:"var(--cp-bg3)",color:TIPO_COLOR[p.tipo||"lavoro"],border:"1px solid var(--cp-border)",padding:"5px 8px",borderRadius:6,fontSize:12.5,fontFamily:"inherit",fontWeight:700}}>
                                {["lavoro","malattia","permesso","assenza","ferie"].map(t=><option key={t} value={t}>{TIPO_IT[t]}</option>)}
                              </select>
                            )}
                          </div>
                          {isRisto && (
                            <Row>
                              <label style={{flex:1,display:"flex",alignItems:"center",gap:8,cursor:"pointer",
                                background:p.turno_pranzo?"#052e16":"var(--cp-bg3)",borderRadius:8,padding:"10px 12px",
                                border:`2px solid ${p.turno_pranzo?"#4ade80":"var(--cp-border)"}`,transition:"all 0.15s"}}>
                                <input type="checkbox" checked={!!p.turno_pranzo}
                                  onChange={e=>updPresenza(selDip,d,"turno_pranzo",e.target.checked)}
                                  style={{width:16,height:16,cursor:"pointer"}}/>
                                <span style={{fontSize:13,fontWeight:700,color:p.turno_pranzo?"#4ade80":"var(--cp-text3)"}}>☀️ Turno Pranzo</span>
                              </label>
                              <label style={{flex:1,display:"flex",alignItems:"center",gap:8,cursor:"pointer",
                                background:p.turno_cena?"#052e16":"var(--cp-bg3)",borderRadius:8,padding:"10px 12px",
                                border:`2px solid ${p.turno_cena?"#4ade80":"var(--cp-border)"}`,transition:"all 0.15s"}}>
                                <input type="checkbox" checked={!!p.turno_cena}
                                  onChange={e=>updPresenza(selDip,d,"turno_cena",e.target.checked)}
                                  style={{width:16,height:16,cursor:"pointer"}}/>
                                <span style={{fontSize:13,fontWeight:700,color:p.turno_cena?"#4ade80":"var(--cp-text3)"}}>🌙 Turno Cena</span>
                              </label>
                            </Row>
                          )}
                          {(isRisto||p.tipo==="lavoro"||!p.tipo)&&(<>
                            <Row>
                              <div style={{flex:1,minWidth:70}}><Lbl c={isSpezzato(p)?"Entrata 1":"Entrata"}/><Inp val={p.entrata} set={v=>updPresenza(selDip,d,"entrata",v)} type="text" ph="es. 8" isTime={true}/></div>
                              <div style={{flex:1,minWidth:70}}><Lbl c={isSpezzato(p)?"Uscita 1":"Uscita"}/><Inp val={p.uscita} set={v=>updPresenza(selDip,d,"uscita",v)} type="text" ph="es. 13" isTime={true}/></div>
                              <div style={{flex:1,minWidth:70}}>
                                <Lbl c="Ore auto"/>
                                <div style={{background:"var(--cp-bg4)",border:"1px solid var(--cp-border)",borderRadius:8,padding:"8px 10px",fontSize:16,fontWeight:800,color:ore>12?"#f87171":"#4ade80"}}>{fmtOre(ore)}{ore>12&&" ⚠️"}</div>
                              </div>
                            </Row>
                            {isSpezzato(p) ? (
                              <Row>
                                <div style={{flex:1,minWidth:70}}><Lbl c="Entrata 2"/><Inp val={p.entrata2} set={v=>updPresenza(selDip,d,"entrata2",v)} type="text" ph="es. 17" isTime={true}/></div>
                                <div style={{flex:1,minWidth:70}}><Lbl c="Uscita 2"/><Inp val={p.uscita2} set={v=>updPresenza(selDip,d,"uscita2",v)} type="text" ph="es. 21" isTime={true}/></div>
                                <div style={{flex:1,minWidth:70,display:"flex",alignItems:"flex-end"}}>
                                  <button type="button" onClick={()=>{ const pres={...(personale.presenze||{}), [presKey(selDip,d)]:{...p, entrata2:"", uscita2:"", spezzato:false}}; savePers({...personale, presenze:pres}); }}
                                    style={{width:"100%",background:"var(--cp-bg3)",color:"#f87171",border:"1px solid var(--cp-border)",borderRadius:8,padding:"9px 4px",fontSize:12.5,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>✕ Togli</button>
                                </div>
                              </Row>
                            ) : (
                              <button type="button" onClick={()=>updPresenza(selDip,d,"spezzato",true)}
                                style={{width:"100%",background:"transparent",color:"#60a5fa",border:"1px dashed var(--cp-border2)",borderRadius:8,padding:"7px",fontSize:12.5,fontWeight:700,cursor:"pointer",fontFamily:"inherit",marginBottom:8}}>
                                + Turno spezzato (2° orario)
                              </button>
                            )}
                            <Row>
                              <Fld label="Ore manuali (sostituiscono il calcolo)" val={p.ore_manuali} set={v=>updPresenza(selDip,d,"ore_manuali",v)} ph="—"/>
                            </Row>
                          </>)}
                          <Row>
                            <Fld label="Straordinari (€)" val={p.straordinari} set={v=>updPresenza(selDip,d,"straordinari",v)}/>
                            <Fld label="Anticipo (€)" val={p.anticipo} set={v=>updPresenza(selDip,d,"anticipo",v)}/>
                          </Row>
                          <div><Lbl c="Note"/><Inp val={p.nota} set={v=>updPresenza(selDip,d,"nota",v)} type="text" ph="Note..."/></div>
                        </div>
                      );
                    })}
                  </Block>
                </>);
              })()}
            </>}

            {tab==="pagamenti"&&<>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
                <div style={{fontSize:13,color:"var(--cp-text2)"}}>Scadenze e pagamenti pianificati</div>
                <button onClick={addPagamento} style={{background:"var(--cp-bg2)",color:"#60a5fa",border:"1px solid #1e3a5f",borderRadius:8,padding:"7px 14px",fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>+ Aggiungi</button>
              </div>

              {pagamenti.length===0&&(
                <div style={{textAlign:"center",color:"var(--cp-text4)",padding:40,fontSize:13}}>Nessun pagamento. Clicca "+ Aggiungi" per iniziare.</div>
              )}

              {pagamenti.map((pag,i)=>{
                const diff = diffGiorni(pag.data_scadenza);
                const scaduto = diff !== null && diff < 0 && !pag.pagato;
                const inScadenza = diff !== null && diff >= 0 && diff <= 7 && !pag.pagato;
                const borderColor = pag.pagato ? "#166534" : scaduto ? "#f87171" : inScadenza ? "#f97316" : "#334155";
                return (
                  <div key={i} style={{background:"var(--cp-bg3)",borderRadius:12,borderLeft:`4px solid ${borderColor}`,padding:14,marginBottom:10}}>
                    <div style={{display:"flex",justifyContent:"space-between",marginBottom:10}}>
                      <span style={{fontSize:11.5,fontWeight:800,letterSpacing:1,color:borderColor}}>
                        {pag.pagato ? "✅ PAGATO" : scaduto ? "🔴 SCADUTO" : inScadenza ? "🟠 IN SCADENZA" : "⏳ PIANIFICATO"}
                      </span>
                      <button onClick={()=>delPagamento(i)} style={{background:"#1a0a0a",color:"#f87171",border:"none",borderRadius:6,padding:"3px 10px",fontSize:12.5,cursor:"pointer",fontFamily:"inherit"}}>✕</button>
                    </div>
                    <Row>
                      <div style={{flex:"2 1 160px"}}><Lbl c="Motivo / Descrizione"/><Inp val={pag.motivo} set={v=>updPagamento(i,"motivo",v)} type="text" ph="es. Affitto, Fornitore X..."/></div>
                      <Fld label="Importo (€)" val={pag.importo} set={v=>updPagamento(i,"importo",v)}/>
                    </Row>
                    <Row>
                      <Fld label="Data scadenza (gg/mm/aaaa)" val={pag.data_scadenza} set={v=>updPagamento(i,"data_scadenza",v)} type="text" flex="2 1 160px"/>
                      {diff !== null && !pag.pagato && (
                        <div style={{flex:"1 1 100px",display:"flex",alignItems:"flex-end",paddingBottom:10}}>
                          <span style={{fontSize:13,fontWeight:700,color:scaduto?"#f87171":inScadenza?"#f97316":"var(--cp-text3)"}}>
                            {scaduto ? `Scaduto ${Math.abs(diff)}gg fa` : diff===0 ? "Oggi!" : `Tra ${diff} giorni`}
                          </span>
                        </div>
                      )}
                    </Row>
                    <div style={{display:"flex",alignItems:"center",gap:12,marginTop:4}}>
                      <label style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",fontSize:13,color:"var(--cp-text2)"}}>
                        <input type="checkbox" checked={pag.pagato||false} onChange={e=>updPagamento(i,"pagato",e.target.checked)}
                          style={{width:16,height:16,cursor:"pointer"}}/>
                        Segna come pagato
                      </label>
                      {pag.pagato && (
                        <Fld label="Data pagato" val={pag.data_pagato||""} set={v=>updPagamento(i,"data_pagato",v)} type="text" flex="1 1 140px"/>
                      )}
                    </div>
                  </div>
                );
              })}
            </>}

            {/* ── RIEPILOGO ANNUALE ── */}
            {tab==="annuale"&&(()=>{
              // Calcola dati per ogni mese dell'anno selezionato
              const annualData = MONTHS.map((mName, m) => {
                const mDays = dim(year, m);
                const mVers = all[vk(year,m)] || [];
                const mAggi = all[mk(year,m)] || {};
                const totVers = mVers.reduce((s,v)=>s+n(v.importo),0);
                const totAggiBarM = AGGI_BAR_VOCI.reduce((s,v)=>s+(mAggi[v]||[]).reduce((ss,a)=>ss+n(a.importo),0),0);
                const totAggiTabM = AGGI_TAB_VOCI.reduce((s,v)=>s+(mAggi[v]||[]).reduce((ss,a)=>ss+n(a.importo),0),0);
                const totAggiM = totAggiBarM + totAggiTabM;
                let movM=0, guadM=0, speseContM=0, speseEleM=0, hasAny=false;
                for(let d=1;d<=mDays;d++){
                  const dd=all[dk(year,m,d)];
                  if(!dd) continue;
                  const hasReal = isRealDay(dd);
                  if(!hasReal) continue;
                  hasAny=true;
                  const c=calcConta(dd);
                  movM+=c.movimento; guadM+=c.guadagno;
                  speseContM+=c.spese_cont; speseEleM+=c.spese_ele;
                }
                return { mName, m, movM, guadM, totAggiM, totAggiBarM, totAggiTabM,
                  guadConAggi: guadM+totAggiM, totVers, speseContM, speseEleM, hasAny };
              });

              const totAnno = annualData.reduce((acc,r)=>({
                movM: acc.movM+r.movM, guadM: acc.guadM+r.guadM,
                totAggiM: acc.totAggiM+r.totAggiM, guadConAggi: acc.guadConAggi+r.guadConAggi,
                totVers: acc.totVers+r.totVers, speseContM: acc.speseContM+r.speseContM,
                speseEleM: acc.speseEleM+r.speseEleM,
              }), {movM:0,guadM:0,totAggiM:0,guadConAggi:0,totVers:0,speseContM:0,speseEleM:0});

              // Scala per barre
              const maxGuad = Math.max(...annualData.map(r=>Math.abs(r.guadConAggi)), 1);
              const maxMov  = Math.max(...annualData.map(r=>Math.abs(r.movM)), 1);

              return (<>
                <div style={{fontSize:12.5,color:"var(--cp-text4)",marginBottom:14,letterSpacing:1}}>ANNO {year}</div>

                {/* KPI annuali */}
                <div style={{display:"flex",flexWrap:"wrap",gap:10,marginBottom:20}}>
                  <Stat label="Movimento anno" val={eur(totAnno.movM)} accent="#4ade80" big/>
                  <Stat label="Guadagno anno" val={eur(totAnno.guadM)} accent="#60a5fa" big/>
                  <Stat label="Aggi anno" val={eur(totAnno.totAggiM)} accent="#fbbf24"/>
                  <Stat label="Guadagno + Aggi" val={eur(totAnno.guadConAggi)} accent={totAnno.guadConAggi>=0?"#a78bfa":"#f87171"} big/>
                  <Stat label="Versato anno" val={eur(totAnno.totVers)} accent="#f87171"/>
                  <Stat label="Spese contanti" val={eur(totAnno.speseContM)} accent="#fb923c"/>
                  <Stat label="Spese elettronico" val={eur(totAnno.speseEleM)} accent="#fb923c"/>
                </div>

                {/* Grafico a barre — Guadagno + Aggi per mese */}
                <Block title="Guadagno + Aggi per Mese" accent="#a78bfa">
                  {annualData.map(r=>{
                    if(!r.hasAny) return (
                      <div key={r.m} style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                        <div style={{width:32,fontSize:11.5,color:"var(--cp-text4)",fontWeight:700,flexShrink:0}}>{r.mName.slice(0,3)}</div>
                        <div style={{fontSize:11.5,color:"var(--cp-border)"}}>—</div>
                      </div>
                    );
                    const pct = Math.abs(r.guadConAggi)/maxGuad*100;
                    const pos = r.guadConAggi >= 0;
                    return (
                      <div key={r.m} style={{marginBottom:8}}>
                        <div style={{display:"flex",justifyContent:"space-between",marginBottom:3}}>
                          <span style={{fontSize:11.5,color:"var(--cp-text2)",fontWeight:700}}>{r.mName.slice(0,3).toUpperCase()}</span>
                          <span style={{fontSize:12.5,fontWeight:800,color:pos?"#a78bfa":"#f87171"}}>{eur(r.guadConAggi)}</span>
                        </div>
                        <div style={{background:"var(--cp-bg4)",borderRadius:4,height:10,overflow:"hidden"}}>
                          <div style={{height:"100%",width:`${pct}%`,background:pos?"linear-gradient(90deg,#7c3aed,#a78bfa)":"#f87171",borderRadius:4,transition:"width 0.3s"}}/>
                        </div>
                      </div>
                    );
                  })}
                </Block>

                {/* Grafico a barre — Movimento */}
                <Block title="Movimento Contante per Mese" accent="#4ade80">
                  {annualData.map(r=>{
                    if(!r.hasAny) return (
                      <div key={r.m} style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}>
                        <div style={{width:32,fontSize:11.5,color:"var(--cp-text4)",fontWeight:700,flexShrink:0}}>{r.mName.slice(0,3)}</div>
                        <div style={{fontSize:11.5,color:"var(--cp-border)"}}>—</div>
                      </div>
                    );
                    const pct = Math.abs(r.movM)/maxMov*100;
                    return (
                      <div key={r.m} style={{marginBottom:8}}>
                        <div style={{display:"flex",justifyContent:"space-between",marginBottom:3}}>
                          <span style={{fontSize:11.5,color:"var(--cp-text2)",fontWeight:700}}>{r.mName.slice(0,3).toUpperCase()}</span>
                          <span style={{fontSize:12.5,fontWeight:800,color:"#4ade80"}}>{eur(r.movM)}</span>
                        </div>
                        <div style={{background:"var(--cp-bg4)",borderRadius:4,height:10,overflow:"hidden"}}>
                          <div style={{height:"100%",width:`${pct}%`,background:"linear-gradient(90deg,#166534,#4ade80)",borderRadius:4,transition:"width 0.3s"}}/>
                        </div>
                      </div>
                    );
                  })}
                </Block>

                {/* Tabella mensile dettagliata */}
                <Block title="Dettaglio Mese per Mese" accent="#60a5fa">
                  {/* header */}
                  <div style={{display:"grid",gridTemplateColumns:"60px 1fr 1fr 1fr",gap:4,marginBottom:8,
                    fontSize:10.5,color:"var(--cp-text4)",fontWeight:800,letterSpacing:1}}>
                    <span>MESE</span><span style={{textAlign:"right"}}>MOVIMENTO</span>
                    <span style={{textAlign:"right"}}>GUAD.+AGGI</span><span style={{textAlign:"right"}}>VERSATO</span>
                  </div>
                  {annualData.map(r=>(
                    <div key={r.m}
                      onClick={()=>{ setMonth(r.m); setTab("riepilogo"); }}
                      style={{display:"grid",gridTemplateColumns:"60px 1fr 1fr 1fr",gap:4,
                        padding:"8px 0",borderBottom:"1px solid #080e1c",cursor:"pointer",
                        opacity:r.hasAny?1:0.3}}>
                      <span style={{fontSize:12.5,fontWeight:800,color: month===r.m?"#60a5fa":"var(--cp-text2)"}}>{r.mName.slice(0,3)}</span>
                      <span style={{fontSize:12.5,color:"#4ade80",textAlign:"right",fontVariantNumeric:"tabular-nums"}}>{r.hasAny?eur(r.movM):"—"}</span>
                      <span style={{fontSize:12.5,fontWeight:700,color:r.guadConAggi>=0?"#a78bfa":"#f87171",textAlign:"right",fontVariantNumeric:"tabular-nums"}}>{r.hasAny?eur(r.guadConAggi):"—"}</span>
                      <span style={{fontSize:12.5,color:"#f87171",textAlign:"right",fontVariantNumeric:"tabular-nums"}}>{r.totVers>0?eur(r.totVers):"—"}</span>
                    </div>
                  ))}
                  {/* riga totale */}
                  <div style={{display:"grid",gridTemplateColumns:"60px 1fr 1fr 1fr",gap:4,
                    padding:"10px 0",fontSize:13,fontWeight:800,marginTop:4}}>
                    <span style={{color:"var(--cp-text)"}}>TOTALE</span>
                    <span style={{color:"#4ade80",textAlign:"right"}}>{eur(totAnno.movM)}</span>
                    <span style={{color:totAnno.guadConAggi>=0?"#a78bfa":"#f87171",textAlign:"right"}}>{eur(totAnno.guadConAggi)}</span>
                    <span style={{color:"#f87171",textAlign:"right"}}>{eur(totAnno.totVers)}</span>
                  </div>
                </Block>

                {/* Confronto mese corrente vs stesso mese anno precedente */}
                {(()=>{
                  const prevYear2 = year - 1;
                  const mDays2 = dim(prevYear2, month);
                  let movPrev=0, guadPrev=0, hasAnyPrev=false;
                  const mAggiPrev = all[mk(prevYear2,month)] || {};
                  const totAggiPrev = [...AGGI_BAR_VOCI,...AGGI_TAB_VOCI].reduce((s,v)=>s+(mAggiPrev[v]||[]).reduce((ss,a)=>ss+n(a.importo),0),0);
                  for(let d=1;d<=mDays2;d++){
                    const dd=all[dk(prevYear2,month,d)];
                    if(!dd) continue;
                    const hasReal=isRealDay(dd);
                    if(!hasReal) continue;
                    hasAnyPrev=true;
                    const c=calcConta(dd);
                    movPrev+=c.movimento; guadPrev+=c.guadagno;
                  }
                  if(!hasAnyPrev) return null;
                  const curMonth = annualData[month];
                  const diffGuad = curMonth.guadConAggi - (guadPrev+totAggiPrev);
                  const diffMov  = curMonth.movM - movPrev;
                  return (
                    <Block title={`${MONTHS[month]} ${year} vs ${MONTHS[month]} ${prevYear2}`} accent="#fbbf24">
                      <RRow label={`Movimento ${year}`} val={eur(curMonth.movM)} color="#4ade80"/>
                      <RRow label={`Movimento ${prevYear2}`} val={eur(movPrev)} color="var(--cp-text3)"/>
                      <RRow label="Differenza movimento" val={eur(diffMov,true)} color={diffMov>=0?"#4ade80":"#f87171"} bold/>
                      <div style={{height:8}}/>
                      <RRow label={`Guad.+Aggi ${year}`} val={eur(curMonth.guadConAggi)} color="#a78bfa"/>
                      <RRow label={`Guad.+Aggi ${prevYear2}`} val={eur(guadPrev+totAggiPrev)} color="var(--cp-text3)"/>
                      <RRow label="Differenza guadagno" val={eur(diffGuad,true)} color={diffGuad>=0?"#4ade80":"#f87171"} bold/>
                    </Block>
                  );
                })()}

              </>);
            })()}

            {/* ── RIEPILOGO ── */}
            {tab==="riepilogo"&&<>
              <div style={{fontSize:12.5,color:"var(--cp-text4)",marginBottom:14,letterSpacing:1}}>GIORNO {day} — {MONTHS[month].toUpperCase()} {year}</div>
              <Block title={`Incasso del giorno — ${day} ${MONTHS[month]}`} accent="#4ade80">
                <RRow label="Bar (totale, POS compreso)" val={eur(n(today.bar))} color="#4ade80"/>
                <RRow label="↳ di cui POS (carta)" val={eur(n(today.pos_bar))} color="#a78bfa"/>
                <RRow label="↳ di cui contanti" val={eur(n(today.bar)-n(today.pos_bar))} color="#4ade80"/>
                {fieldOn("risto")&&<RRow label="Ristorante" val={eur(n(today.risto))} color="#4ade80"/>}
                {n(today.art_tabacchi)!==0&&<RRow label="Articoli tabacchi" val={eur(n(today.art_tabacchi))} color="#a3e635"/>}
                <RRow label="TOTALE INCASSO" val={eur(n(today.bar)+n(today.risto)+n(today.art_tabacchi))} color="#4ade80" bold/>
              </Block>
              <div style={{display:"flex",flexWrap:"wrap",gap:10,marginBottom:16}}>
                <Stat label="Movimento oggi" val={eur(calc.movimento)} accent="#4ade80" big/>
                <Stat label="Guadagno oggi" val={eur(calc.guadagno)} accent={calc.guadagno>=0?"#60a5fa":"#f87171"} big/>
                <Stat label="Cassa accumulata" val={eur(cassaOggi)} accent={cassaOggi>=0?"#a78bfa":"#f87171"} big/>
                <Stat label="Spese oggi" val={eur(calc.spese_tot)} accent="#f87171"/>
              </div>

              <Block title="Dettaglio Movimento Contante" accent="#4ade80">
                {/* Bar */}
                {n(today.bar)>0&&<RRow label="Bar (totale incasso)" val={eur(n(today.bar),true)} color="#4ade80"/>}
                {n(today.pos_bar)>0&&<RRow label="  − POS Bar" val={eur(-n(today.pos_bar),true)} color="#f87171"/>}
                {n(today.bar)>0&&<RRow label="  = Bar (contante)" val={eur(n(today.bar)-n(today.pos_bar),true)} color="#4ade80"/>}
                {/* Ristorante */}
                {n(today.risto)>0&&<RRow label="Ristorante" val={eur(n(today.risto),true)} color="#4ade80"/>}
                {/* Tabacchi */}
                {n(today.tab_venduto)>0&&<RRow label="Tabacchi (venduto)" val={eur(n(today.tab_venduto),true)} color="#fbbf24"/>}
                {n(today.tab_pos)>0&&<RRow label="  − POS Tabacchi" val={eur(-n(today.tab_pos),true)} color="#f87171"/>}
                {n(today.tab_venduto)>0&&<RRow label="  = Tabacchi (rimasti)" val={eur(calc.tab_rim,true)} color="#fbbf24"/>}
                {/* Articoli Tabacchi */}
                {n(today.art_tabacchi)>0&&<RRow label="Articoli Tabacchi" val={eur(n(today.art_tabacchi),true)} color="#a3e635"/>}
                {/* Gratta */}
                {n(today.gratta_venduto)>0&&<RRow label="Gratta (venduto)" val={eur(n(today.gratta_venduto),true)} color="#facc15"/>}
                {n(today.gratta_pagati)>0&&<RRow label="  − Gratta (pagati)" val={eur(-n(today.gratta_pagati),true)} color="#f87171"/>}
                {n(today.gratta_venduto)>0&&<RRow label="  = Gratta (rimasti)" val={eur(calc.gratta_rim,true)} color="#facc15"/>}
                {/* Lotto */}
                {n(today.lotto_venduto)>0&&<RRow label="Lotto (venduto)" val={eur(n(today.lotto_venduto),true)} color="#f97316"/>}
                {n(today.lotto_pagati)>0&&<RRow label="  − Lotto (pagati)" val={eur(-n(today.lotto_pagati),true)} color="#f87171"/>}
                {n(today.lotto_venduto)>0&&<RRow label="  = Lotto (rimasti)" val={eur(calc.lotto_rim,true)} color="#f97316"/>}
                {/* Altri — solo movimento */}
                {[
                  ["Scommesse", n(today.toto), "#34d399"],
                  ["Virtual", n(today.virtual), "#60a5fa"],
                  ["Lotteria Natale", n(today.lotteria), "#f472b6"],
                  ["LIS", n(today.lis), "#c084fc"],
                  ["SISAL", n(today.sisal), "#c084fc"],
                  ["Valori Bollati", n(today.valori), "#c084fc"],
                  ["Servizi", n(today.servizi), "#34d399"],
                  ["Distributore", n(today.dist_prelievo), "#f97316"],
                  ["Slot raccolto", n(today.slot_raccolto), "#e879f9"],
                  ["Slot monete", n(today.slot_monete), "#e879f9"],
                  ["− Slot refill", -n(today.slot_refill), "#f87171"],
                  ["PF (ieri−domani)", calc.pf_diff, calc.pf_diff>=0?"#4ade80":"#f87171"],
                  ["Monete (oggi−domani)", calc.monete_diff, calc.monete_diff>=0?"#4ade80":"#f87171"],
                  ["Debiti (oggi−domani)", calc.debiti_diff, calc.debiti_diff>=0?"#4ade80":"#f87171"],
                  ["− Spese contanti", -calc.spese_cont, "#f87171"],
                  ["± Arrotondamento", n(today.arrotondamento), "var(--cp-text2)"],
                ].filter(([,v])=>v!==0).map(([l,v,c])=><RRow key={l} label={l} val={eur(v,true)} color={c}/>)}
                <div style={{height:4}}/>
                <RRow label="TOTALE MOVIMENTO" val={eur(calc.movimento)} color="#4ade80" bold/>
              </Block>

              <Block title="Dettaglio Guadagno" accent="#60a5fa">
                <div style={{fontSize:11.5,color:"var(--cp-text4)",marginBottom:8}}>
                  Giochi (anche Lotteria Natale), Servizi e Distributore confluiscono solo nel movimento — il guadagno è coperto dagli Aggi
                </div>
                {[
                  ["Bar+Risto (incl. POS)", n(today.bar)+n(today.risto), "#4ade80"],
                  ["Articoli Tabacchi", n(today.art_tabacchi), "#a3e635"],
                  ["− Spese contanti", -calc.spese_cont, "#f87171"],
                  ["− Spese elettronico", -calc.spese_ele, "#fb923c"],
                ].filter(([,v])=>v!==0).map(([l,v,c])=><RRow key={l} label={l} val={eur(v,true)} color={c}/>)}
                {n(today.pos_bar)>0&&<RRow label="di cui POS Bar" val={eur(n(today.pos_bar))} color="#a78bfa"/>}
                <RRow label="GUADAGNO GIORNO" val={eur(calc.guadagno)} color={calc.guadagno>=0?"#60a5fa":"#f87171"} bold/>
              </Block>

              <Block title="Spese Giornaliere" accent="#f87171">
                <RRow label="Spese contanti" val={eur(calc.spese_cont)} color="#f87171"/>
                <RRow label="Spese elettronico" val={eur(calc.spese_ele)} color="#fb923c"/>
                <RRow label="TOTALE SPESE" val={eur(calc.spese_tot)} color="#f87171" bold/>
                {(today.spese||[]).length>0&&(()=>{
                  const spese = today.spese||[];
                  const somma = (t,f) => spese.filter(x=>tipoSpesa(x)===t).reduce((a,x)=>a+n(x[f]),0);
                  return (<>
                    <div style={{height:8}}/>
                    {[["contante","💵 CONTANTI","#f87171"],["elettronico","💳 ELETTRONICO","#fb923c"]].map(([f,tit,col])=>{
                      const righe = Object.keys(NOME_TIPO).map(t=>[t,somma(t,f)]).filter(([,v])=>v>0);
                      return righe.length>0&&<Fragment key={f}>
                        <div style={{fontSize:11.5,color:col,fontWeight:700,margin:"6px 0 4px"}}>{tit}</div>
                        {righe.map(([t,v])=><RRow key={t} label={NOME_TIPO[t]} val={eur(v)} color="var(--cp-text2)"/>)}
                      </Fragment>;
                    })}
                  </>);
                })()}
              </Block>

              {/* POS Distributore — solo annotazione */}
              {n(today.dist_slot_pos)>0&&(
                <Block title="POS Distributore" accent="var(--cp-text4)">
                  <div style={{fontSize:11.5,color:"var(--cp-text4)",marginBottom:6}}>
                    📝 Solo annotazione — non influisce su movimento né guadagno
                  </div>
                  <RRow label="POS Distributore" val={eur(n(today.dist_slot_pos))} color="var(--cp-text3)"/>
                </Block>
              )}

              <ContoMese/>

              <Block title="Cassa Accumulata" accent="#a78bfa">
                <RRow label="Residuo mese precedente" val={eur(residuoPrecedente)} color="var(--cp-text3)"/>
                <RRow label="Movimenti mese corrente" val={eur(movMensile)} color="#4ade80"/>
                <RRow label="− Totale versato" val={eur(-totVersati)} color="#f87171"/>
                <RRow label="CASSA ATTUALE" val={eur(cassaAccumulata)} color={cassaAccumulata>=0?"#a78bfa":"#f87171"} bold/>
              </Block>

              <button onClick={()=>window.print()} style={{width:"100%",background:"var(--cp-bg3)",color:"var(--cp-text3)",border:"1px solid #1e293b",borderRadius:10,padding:13,fontSize:13,cursor:"pointer",fontFamily:"inherit",marginTop:4}}>🖨️ Stampa / Salva PDF</button>

              {/* PIN MANAGEMENT */}
              <div style={{background:"var(--cp-bg3)",borderRadius:10,padding:12,marginTop:8,border:"1px solid #1e293b"}}>
                <div style={{fontSize:11.5,color:"#fbbf24",fontWeight:800,letterSpacing:1,marginBottom:10}}>🔐 SICUREZZA PIN</div>

                {/* PIN ADMIN */}
                <div style={{marginBottom:8}}>
                  <div style={{fontSize:12.5,color:"var(--cp-text2)",marginBottom:6}}>
                    👔 PIN Admin (6 cifre) — {hasAdminPIN() ? "✅ attivo" : "❌ non impostato"}
                  </div>
                  <div style={{display:"flex",gap:8}}>
                    {!hasAdminPIN() ? (
                      <button onClick={()=>setPinMode("setup_admin")} style={{flex:1,background:"#1a1400",color:"#fbbf24",border:"1px solid #713f12",borderRadius:8,padding:10,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                        🔒 Imposta PIN Admin
                      </button>
                    ) : (
                      <>
                        <button onClick={()=>setPinMode("change_admin")} style={{flex:1,background:"var(--cp-bg2)",color:"#60a5fa",border:"1px solid #1e3a5f",borderRadius:8,padding:10,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                          🔄 Cambia
                        </button>
                        <button onClick={()=>setConfirmRemAdminPIN(true)}
                          style={{flex:1,background:"#1a0a0a",color:"#f87171",border:"1px solid #7f1d1d",borderRadius:8,padding:10,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                          ✕ Rimuovi
                        </button>
                      </>
                    )}
                  </div>
                  {confirmRemAdminPIN&&(
                    <div style={{background:"#1a0505",border:"1px solid #7f1d1d",borderRadius:10,padding:12,marginTop:10}}>
                      <div style={{fontSize:13,color:"#f87171",marginBottom:10}}>Rimuovere il PIN admin? L'app non sarà più protetta.</div>
                      <div style={{display:"flex",gap:8}}>
                        <button onClick={()=>{ removeAdminPIN(); setCurrentRole("admin"); setConfirmRemAdminPIN(false); }}
                          style={{flex:1,background:"#7f1d1d",color:"#fca5a5",border:"none",borderRadius:7,padding:9,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>Sì, rimuovi</button>
                        <button onClick={()=>setConfirmRemAdminPIN(false)}
                          style={{flex:1,background:"var(--cp-border)",color:"var(--cp-text2)",border:"none",borderRadius:7,padding:9,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>Annulla</button>
                      </div>
                    </div>
                  )}
                </div>
                <div style={{fontSize:11.5,color:"var(--cp-text4)",marginTop:6}}>
                  I PIN dipendenti si impostano nella scheda di ogni dipendente (tab Personale).
                </div>

                {/* TIMEOUT INATTIVITÀ */}
                {hasAdminPIN()&&<div style={{borderTop:"1px solid #1e293b",paddingTop:12,marginTop:12}}>
                  <div style={{fontSize:11.5,color:"#a78bfa",fontWeight:800,letterSpacing:1,marginBottom:10}}>⏱ BLOCCO AUTOMATICO</div>
                  <div style={{display:"flex",flexDirection:"column",gap:10}}>
                    {[
                      {role:"admin", label:"👔 Admin", opts:[5,10,15,30,60]},
                      {role:"dipendente", label:"👤 Dipendente", opts:[5,10,15,30]},
                    ].map(({role,label,opts})=>(
                      <div key={role} style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                        <span style={{fontSize:13,color:"var(--cp-text2)"}}>{label}</span>
                        <select value={inactivityCfg[role]||30}
                          onChange={e=>saveInactivityCfg({...inactivityCfg,[role]:+e.target.value})}
                          style={{background:"var(--cp-bg4)",color:"#a78bfa",border:"1px solid #4c1d95",
                            borderRadius:7,padding:"6px 10px",fontSize:13,fontFamily:"inherit",cursor:"pointer"}}>
                          {opts.map(m=><option key={m} value={m}>{m} min</option>)}
                        </select>
                      </div>
                    ))}
                  </div>
                  <div style={{fontSize:11.5,color:"var(--cp-text4)",marginTop:8}}>
                    L'app si blocca automaticamente dopo il tempo di inattività selezionato. I dati non vengono mai cancellati.
                  </div>
                </div>}
              </div>

              <button onClick={()=>{
                const blob = new Blob([JSON.stringify(all, null, 2)], {type:"application/json"});
                const a = document.createElement("a");
                a.href = URL.createObjectURL(blob);
                a.download = `cassa-pro-backup-${year}.json`;
                a.click();
                localStorage.setItem("cassapro_last_backup", new Date().toISOString());
              }} style={{width:"100%",background:"var(--cp-bg3)",color:"#4ade80",border:"1px solid #166534",borderRadius:10,padding:13,fontSize:13,cursor:"pointer",fontFamily:"inherit",marginTop:8}}>
                💾 Backup completo (JSON)
              </button>

              <button onClick={()=>pdfGuadagniMese(all, year, month)}
                style={{width:"100%",background:"var(--cp-bg3)",color:"#4ade80",border:"1px solid #166534",borderRadius:10,padding:13,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit",marginTop:8}}>
                📄 PDF solo guadagni — {MONTHS[month]} {year}
              </button>
              <button onClick={()=>pdfRiepilogoMese(all, year, month)}
                style={{width:"100%",background:"var(--cp-bg3)",color:"#60a5fa",border:"1px solid #1e3a5f",borderRadius:10,padding:13,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit",marginTop:8}}>
                📄 Riepilogo PDF — {MONTHS[month]} {year}
              </button>
              <button onClick={()=>pdfRiepilogoAnno(all, year)}
                style={{width:"100%",background:"var(--cp-bg3)",color:"#60a5fa",border:"1px solid #1e3a5f",borderRadius:10,padding:13,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit",marginTop:8}}>
                📄 Riepilogo PDF — Anno {year}
              </button>

              <button onClick={()=> exportExcel({
                all, year, month, MONTHS, dim, dk, emptyDay, calcDay, n,
                AGGI_BAR_VOCI, AGGI_TAB_VOCI, aggiLabel, mk, vk, pk, pgk
              })} style={{width:"100%",background:"var(--cp-bg3)",color:"#4ade80",border:"1px solid #166534",borderRadius:10,padding:13,fontSize:13,cursor:"pointer",fontFamily:"inherit",marginTop:8}}>
                📊 Esporta Excel (.xlsx) — {MONTHS[month]} {year}
              </button>

              {/* GOOGLE DRIVE SYNC */}
              <div style={{background:"var(--cp-bg3)",borderRadius:10,padding:12,marginTop:8,border:"1px solid #1e3a5f"}}>
                <div style={{fontSize:11.5,color:"#60a5fa",fontWeight:800,letterSpacing:1,marginBottom:10}}>☁️ SYNC GOOGLE DRIVE</div>
                <div style={{display:"flex",gap:8}}>
                  <button onClick={()=>handleDriveSave()} disabled={driveStatus==="syncing"||driveStatus==="confirm_save"}
                    style={{flex:1,background:"var(--cp-bg2)",color:"#4ade80",border:"1px solid #166534",borderRadius:8,padding:11,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                    {driveStatus==="syncing"?"⏳ Salvataggio...":driveStatus==="ok"?"✅ Fatto!":driveStatus==="error"?"❌ Errore, non salvato":"☁️ Salva su Drive"}
                  </button>
                  <button onClick={handleDriveLoad} disabled={driveStatus==="syncing"||driveStatus==="confirm_load"}
                    style={{flex:1,background:"var(--cp-bg2)",color:"#60a5fa",border:"1px solid #1e3a5f",borderRadius:8,padding:11,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                    {driveStatus==="syncing"?"⏳ Caricamento...":driveStatus==="nobackup"?"❌ Nessun backup":"📥 Carica da Drive"}
                  </button>
                </div>
                {driveStatus==="confirm_save"&&(
                  <div style={{background:"var(--cp-bg2)",border:"1px solid #f97316",borderRadius:10,padding:12,marginTop:10}}>
                    <div style={{fontSize:13,color:"#f97316",marginBottom:10,fontWeight:700,lineHeight:1.4}}>
                      ⚠️ Su Drive c'è un salvataggio più recente ({driveData}), fatto da un altro dispositivo. Se continui lo copri con i dati di questo.
                    </div>
                    <div style={{display:"flex",gap:8}}>
                      <button onClick={()=>handleDriveSave(true)}
                        style={{flex:1,background:"var(--cp-bg4)",color:"#f87171",border:"1px solid var(--cp-border)",borderRadius:7,padding:9,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>Sovrascrivi</button>
                      <button onClick={()=>setDriveStatus("")}
                        style={{flex:1,background:"var(--cp-border)",color:"var(--cp-text2)",border:"none",borderRadius:7,padding:9,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>Annulla</button>
                    </div>
                  </div>
                )}
                {/* Conferma caricamento Drive — inline, funziona su mobile */}
                {driveStatus==="confirm_load"&&(
                  <div style={{background:"var(--cp-bg2)",border:"1px solid #f97316",borderRadius:10,padding:12,marginTop:10}}>
                    <div style={{fontSize:13,color:"#f97316",marginBottom:10,fontWeight:700}}>
                      ⚠️ I dati locali verranno sostituiti con quelli del Drive. Continuare?
                    </div>
                    <div style={{display:"flex",gap:8}}>
                      <button onClick={handleDriveLoadConfirmed}
                        style={{flex:1,background:"var(--cp-border2)",color:"#60a5fa",border:"none",borderRadius:7,padding:9,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit"}}>
                        Sì, carica
                      </button>
                      <button onClick={()=>setDriveStatus("")}
                        style={{flex:1,background:"var(--cp-border)",color:"var(--cp-text2)",border:"none",borderRadius:7,padding:9,fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>
                        Annulla
                      </button>
                    </div>
                  </div>
                )}
                <div style={{fontSize:11.5,color:"var(--cp-text4)",marginTop:8}}>La prima volta ti chiederà di autorizzare con Google</div>
              </div>

              <label style={{display:"block",width:"100%",background:"var(--cp-bg3)",color:"#a78bfa",border:"1px solid #3b0764",borderRadius:10,padding:13,fontSize:13,cursor:"pointer",fontFamily:"inherit",marginTop:8,textAlign:"center",boxSizing:"border-box"}}>
                {restoreStatus==="ok"?"✅ Ripristinato!":restoreStatus==="error"?"❌ File non valido":"📂 Ripristina da backup (JSON)"}
                <input type="file" accept=".json" style={{display:"none"}} onChange={e=>{
                  const file = e.target.files[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = (ev) => {
                    try {
                      sostituisciDati(JSON.parse(ev.target.result));
                      setRestoreStatus("ok");
                      setTimeout(()=>setRestoreStatus(""),3000);
                    } catch {
                      setRestoreStatus("error");
                      setTimeout(()=>setRestoreStatus(""),3000);
                    }
                  };
                  reader.readAsText(file);
                  e.target.value = ""; // permette di riscegliere lo stesso file
                }}/>
              </label>
              {copiaC&&(
                <button onClick={()=>{ try { const c=JSON.parse(localStorage.getItem(COPIA_KEY)); if(datiValidi(c)&&window.confirm("Tornare ai dati che avevi prima dell'ultimo caricamento?")) sostituisciDati(c); } catch {} }}
                  style={{width:"100%",background:"transparent",color:"var(--cp-text3)",border:"1px dashed var(--cp-border2)",borderRadius:10,padding:11,fontSize:13,fontWeight:700,cursor:"pointer",fontFamily:"inherit",marginTop:8}}>
                  ↩︎ Torna ai dati di prima dell'ultimo caricamento
                </button>
              )}
            </>}

          </div>
        </>
      )}

      {/* ── NOTA RAPIDA FLOATING ── */}
      {view!=="annual"&&<>
        {/* Bottone floating */}
        <button onClick={()=>setNotaOpen(true)}
          style={{position:"fixed",bottom:24,right:20,width:52,height:52,borderRadius:"50%",
            background: today.nota_rapida ? "#1a1400" : "var(--cp-bg3)",
            color: today.nota_rapida ? "#fbbf24" : "var(--cp-text4)",
            border:`2px solid ${today.nota_rapida?"#fbbf24":"#334155"}`,
            fontSize:22,cursor:"pointer",zIndex:30,boxShadow:"0 4px 20px #00000088",
            display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"inherit"}}>
          📝
        </button>

        {/* Modal nota rapida */}
        {notaOpen&&(
          <div style={{position:"fixed",inset:0,background:"#00000099",zIndex:50,
            display:"flex",alignItems:"flex-end",justifyContent:"center"}}>
            <div style={{background:"var(--cp-bg2)",borderRadius:"20px 20px 0 0",padding:"20px 20px 32px",
              width:"100%",maxWidth:700,border:"1px solid #1e293b",borderBottom:"none"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
                <div>
                  <div style={{fontSize:13,fontWeight:800,color:"#fbbf24",letterSpacing:1}}>📝 NOTA RAPIDA</div>
                  <div style={{fontSize:11.5,color:"var(--cp-text4)",marginTop:2}}>
                    {String(day).padStart(2,"0")}/{String(month+1).padStart(2,"0")}/{year}
                  </div>
                </div>
                <button onClick={()=>setNotaOpen(false)}
                  style={{background:"var(--cp-border)",color:"var(--cp-text2)",border:"none",borderRadius:8,
                    padding:"6px 12px",fontSize:13,cursor:"pointer",fontFamily:"inherit"}}>✕</button>
              </div>
              <textarea
                autoFocus
                value={today.nota_rapida||""}
                onChange={e=>upd("nota_rapida",e.target.value)}
                placeholder="Scrivi qui una nota per oggi... (es. chiusura anticipata, problema slot 2, fornitore chiamato...)"
                style={{width:"100%",background:"var(--cp-bg4)",color:"var(--cp-text)",
                  border:`1px solid ${today.nota_rapida?"#fbbf24":"var(--cp-border)"}`,
                  borderRadius:10,padding:14,fontSize:14,minHeight:130,
                  boxSizing:"border-box",resize:"none",fontFamily:"inherit",lineHeight:1.6,outline:"none"}}/>
              {today.nota_rapida&&(
                <button onClick={()=>{upd("nota_rapida","");}}
                  style={{marginTop:8,background:"transparent",color:"var(--cp-text4)",border:"none",
                    fontSize:12.5,cursor:"pointer",fontFamily:"inherit"}}>
                  🗑 Cancella nota
                </button>
              )}
            </div>
          </div>
        )}
      </>}

      {/* Footer copyright */}
      <div style={{textAlign:"center",padding:"24px 16px 32px",borderTop:"1px solid var(--cp-border)",marginTop:8}}>
        <div style={{fontSize:11.5,color:"var(--cp-text4)",letterSpacing:0.5,lineHeight:1.8}}>
          © 2026 Leonardo Liu
        </div>
        <div style={{fontSize:10.5,color:"var(--cp-text4)",opacity:0.6,marginTop:2,letterSpacing:0.5}}>
          Idea e proprietà intellettuale di Leonardo Liu
        </div>
        <div style={{fontSize:10.5,color:"var(--cp-text4)",opacity:0.4,marginTop:1,letterSpacing:0.5}}>
          Sviluppato con Claude AI · Anthropic
        </div>
        <div style={{fontSize:12,color:"var(--cp-text3)",fontWeight:800,marginTop:8,letterSpacing:0.5}}>
          Versione {APP_VERSION}
        </div>
      </div>

    </div>
  );
}
