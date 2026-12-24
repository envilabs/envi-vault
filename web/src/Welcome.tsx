// What someone sees before signing in.
import { useEffect, useState } from "react";
import { api, type Kind } from "./api";
import { KindIcon, Mark } from "./icons";
import { installed, onApple, place, Steps, useInstall } from "./Install";

const failed = new URLSearchParams(location.search).get("sign-in") === "failed";
const kinds: [Kind, string][] = [["login", "Passwords"], ["phrase", "Secret phrases"], ["card", "Cards"], ["note", "Notes"], ["contact", "Contacts"]];

export function Welcome() {
  const install = useInstall();
  // On an iPhone the home screen app keeps its own Vault, so signing in here first would mean doing it twice.
  const [here, setHere] = useState(!onApple || installed());
  useEffect(() => {
    if (failed) history.replaceState(null, "", "/");
  }, []);
  return (
    <div className="welcome">
      <div className="welcome-top"><b>Envi Vault</b><span className="beta">Beta</span></div>
      <div className="welcome-mark"><Mark width={148} /></div>
      <div className="welcome-text">
        <h1>Lock away what only you should see</h1>
        <ul className="welcome-kinds">{kinds.map(([kind, name]) => <li key={kind}><KindIcon of={kind} />{name}</li>)}</ul>
        <p>Everything is locked on your device before it is sent. Envi can't read it.</p>
        <p className="problem" role="alert">{failed && "Sign-in didn't finish. Try again."}</p>
        {here ? (
          <div className="welcome-buttons">
            <button className="button accent" onClick={api.signIn}>Sign in with Envi</button>
            {install && <button className="button" onClick={install}>Add to {place}</button>}
          </div>
        ) : (
          <>
            <Steps />
            <button className="link" onClick={() => setHere(true)}>Use it in Safari instead</button>
          </>
        )}
      </div>
    </div>
  );
}
