import "@fontsource-variable/inter";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, type Here, says } from "./api";
import { App } from "./App";
import { Mark } from "./icons";
import { Locked } from "./Locked";
import { Start } from "./Start";
import "./styles.css";
import { Welcome } from "./Welcome";

function Vault() {
  const [now, setNow] = useState<Here | null>(null);
  const [problem, setProblem] = useState("");
  const load = useCallback(() => api.here().then((h) => { setNow(h); setProblem(""); }, (e) => setProblem(says(e))), []);
  useEffect(() => {
    void load();
    return api.on("changed", load);
  }, [load]);

  if (problem) return <div className="notice"><Mark width={64} /><h1>Vault couldn't start</h1><p>{problem}</p><button className="button accent" onClick={load}>Try again</button></div>;
  if (!now) return null;
  if (!now.ready) return now.person && !now.signedOut ? <Start email={now.person.email} onDone={() => {
    // Browsers may clear what sites keep when space runs low. This asks them not to.
    void navigator.storage?.persist?.();
    void load();
  }} /> : <Welcome />;
  return now.open ? <App /> : <Locked passkey={now.passkey} email={now.person?.email ?? ""} />;
}

createRoot(document.getElementById("root")!).render(<Vault />);
