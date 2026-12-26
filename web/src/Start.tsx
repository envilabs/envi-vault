// Setting up a new Vault, or adding this device to the one someone has.
import { useCallback, useEffect, useState } from "react";
import { api, type Begin, says } from "./api";
import { day, Field, MasterPassword, NewPassword, Page, Problem, Recovery, useWork } from "./parts";

type Step = { at: "begin" } | { at: "recovery key"; code: string } | { at: "recover" } | { at: "start over" } | { at: "finish"; recovered: boolean } | { at: "forgot" };

export function Start({ email, onDone }: { email: string; onDone: () => void }) {
  const [begin, setBegin] = useState<Begin | null>(null);
  const [step, setStep] = useState<Step>({ at: "begin" });
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const { busy, problem, setProblem, run, submit } = useWork();
  const signOut = () => void api.signOut();

  const start = useCallback(async () => {
    setProblem("");
    setBegin(null);
    setStep({ at: "begin" });
    await api.begin().then(setBegin, (problem) => setProblem(says(problem)));
  }, [setProblem]);
  useEffect(() => void start(), [start]);

  const waiting = begin?.state === "join" && step.at === "begin" && !problem;
  useEffect(() => {
    if (!waiting) return;
    let timer = 0;
    const ask = () => api.joined().then((yes) => (yes ? setStep({ at: "finish", recovered: false }) : (timer = window.setTimeout(ask, 2000))), (problem) => setProblem(says(problem)));
    timer = window.setTimeout(ask, 2000);
    return () => clearTimeout(timer);
  }, [waiting, setProblem]);

  if (!begin) return (
    <Page title="Your Vault" onBack={problem ? signOut : undefined}>
      {problem ? <><Problem>{problem}</Problem><button className="button" onClick={start}>Try again</button></> : <p className="note">Checking your account</p>}
    </Page>
  );
  if (step.at === "recovery key") return (
    <Page title="Save your recovery key">
      <Recovery code={step.code} button="Open my Vault" problem={problem} busy={busy} onSaved={() => run(async () => { await api.created(); onDone(); })} />
    </Page>
  );
  if (begin.state === "first") return (
    <Page title="Choose a master password" onBack={signOut}>
      <p>It opens your Vault and is never sent to us, so we can't reset it. Use one that you don't use anywhere else.</p>
      <NewPassword label="Master password" button="Continue" busy={busy} problem={problem} onSet={(password) => run(async () => setStep({ at: "recovery key", code: await api.create(password) }))} />
      <p className="note">Signed in as {email}</p>
    </Page>
  );
  if (step.at === "finish") return (
    <Page title="Enter your master password">
      <p>The same one as on your other devices. This device will open with it.</p>
      <form onSubmit={submit(async () => { await api.finish(password, false); onDone(); })}>
        <MasterPassword value={password} onChange={setPassword} autoFocus />
        <Problem>{problem}</Problem>
        <button className="button accent" disabled={busy || !password}>{busy ? "Opening" : "Open my Vault"}</button>
      </form>
      {step.recovered && <p className="note">Forgot it? <button className="link" onClick={() => { setProblem(""); setStep({ at: "forgot" }); }}>Choose a new one</button></p>}
    </Page>
  );
  if (step.at === "forgot") return (
    <Page title="Choose a new master password" onBack={() => { setProblem(""); setStep({ at: "finish", recovered: true }); }}>
      <p>It replaces the old one on all your devices.</p>
      <NewPassword label="New master password" button="Save and open" busy={busy} problem={problem} onSet={(password) => run(async () => { await api.finish(password, true); onDone(); })} />
    </Page>
  );
  if (step.at === "start over") return (
    <Page title="Start over" onBack={() => { setProblem(""); setStep({ at: "recover" }); }}>
      <p>If you lost your recovery key and every device, nobody can open this Vault again. You can delete it and start with an empty one.</p>
      <p>It is deleted after 3 days. Until then, any device that still opens it can stop this.</p>
      <Problem>{problem}</Problem>
      <button className="button danger" disabled={busy} onClick={() => run(async () => { await api.startOver(); await start(); })}>Delete my Vault in 3 days</button>
    </Page>
  );
  if (step.at === "recover") return (
    <Page title="Use your recovery key" onBack={start}>
      <form onSubmit={submit(async () => { await api.recover(code); setCode(""); setStep({ at: "finish", recovered: true }); })}>
        <Field label="Recovery key" value={code} onChange={setCode} autoFocus />
        <Problem>{problem}</Problem>
        <button className="button accent" disabled={busy || !code.trim()}>Continue</button>
      </form>
      {begin.eraseAt ? <p className="note">This Vault will be deleted on {day(begin.eraseAt / 1000)}. Then you can start a new one here.</p>
        : <p className="note">Lost it, and every device too? <button className="link" onClick={() => { setProblem(""); setStep({ at: "start over" }); }}>Start over</button></p>}
    </Page>
  );
  return (
    <Page title="Add this device" onBack={signOut}>
      <p>On a device that already has your Vault, open Settings, then Add a device, and type this code.</p>
      <output className="long-code" data-short>{begin.code}</output>
      {problem ? <><Problem>{problem}</Problem><button className="button" onClick={start}>Get a new code</button></>
        : <p className="note" role="status">Waiting for the other device. The code works for 10 minutes.</p>}
      <p className="note">Can't get to that device? <button className="link" onClick={() => { setProblem(""); setStep({ at: "recover" }); }}>Use your recovery key</button></p>
    </Page>
  );
}
