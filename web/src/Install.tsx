// Putting the app on the home screen. Browsers that can ask do so with one tap; Safari needs the person to do it.
import { useEffect, useState } from "react";
import { Setting } from "./parts";

type Prompt = Event & { prompt: () => Promise<{ outcome: "accepted" | "dismissed" }> };
let prompt: Prompt | null = null;
const told = new Set<() => void>();
addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  prompt = event as Prompt;
  told.forEach((run) => run());
});
addEventListener("appinstalled", () => {
  prompt = null;
  told.forEach((run) => run());
});

export const installed = () => matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
/** iPhones and iPads. An iPad says it is a Mac, but no Mac has a touch screen. */
export const onApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Mac") && navigator.maxTouchPoints > 1);
const onMacSafari = !onApple && /Mac/.test(navigator.userAgent) && /Safari/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|Firefox/.test(navigator.userAgent);
export const place = onApple || /Android/.test(navigator.userAgent) ? "home screen" : "computer";

/** Null when this browser can't ask, or the app is installed already. */
export function useInstall() {
  const [ask, setAsk] = useState(prompt);
  useEffect(() => {
    const run = () => setAsk(prompt);
    told.add(run);
    return () => void told.delete(run);
  }, []);
  return ask && (async () => {
    await ask.prompt();
    prompt = null;
    told.forEach((run) => run());
  });
}

const Share = () => (
  <svg className="share" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Share">
    <path d="M12 15V3.5M8 7l4-4 4 4M7 11H5.5v9.5h13V11H17" />
  </svg>
);

export const Steps = () => (
  <ol className="install-steps">
    <li>Tap <Share /> in Safari. If you don't see it, tap <b>•••</b> first.</li>
    <li>Choose <b>Add to Home Screen</b>.</li>
    <li>Open Envi Vault from there and sign in.</li>
  </ol>
);

/** The row in Settings. */
export function InstallSetting() {
  const install = useInstall();
  if (installed()) return null;
  const how = onApple ? "In Safari, tap Share, then Add to Home Screen." : onMacSafari ? "In Safari, choose File, then Add to Dock." : "";
  if (!install && !how) return null;
  return (
    <Setting name={`Add to ${place}`} about={how || "Opens like any other app, also without a connection."}>
      {install && <button className="button" onClick={install}>Add</button>}
    </Setting>
  );
}
