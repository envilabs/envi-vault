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
  const [here, setHere] = useState<Here | null>(null);
  const [problem, setProblem] = useState("");
  const load = useCallback(() => api.here().then((found) => { setHere(found); setProblem(""); }, (problem) => setProblem(says(problem))), []);
  useEffect(() => {
    void load();
    return api.on("changed", load);
  }, [load]);

  if (problem) return <div className="notice"><Mark width={64} /><h1>Vault couldn't start</h1><p>{problem}</p><button className="button accent" onClick={load}>Try again</button></div>;
  if (!here) return null;
  if (!here.ready) return here.person && !here.signedOut ? <Start email={here.person.email} onDone={() => {
    // Browsers may clear what sites keep when space runs low. This asks them not to.
    void navigator.storage?.persist?.();
    void load();
  }} /> : <Welcome />;
  return here.open ? <App /> : <Locked passkey={here.passkey} email={here.person?.email ?? ""} />;
}

createRoot(document.getElementById("root")!).render(<Vault />);
