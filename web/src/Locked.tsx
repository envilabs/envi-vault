// The closed Vault.
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Mark } from "./icons";
import { MasterPassword, Page, Problem, useWork } from "./parts";
import { SignOut } from "./SignOut";

export function Locked({ passkey, email }: { passkey: boolean; email: string }) {
  const [password, setPassword] = useState("");
  const [forgot, setForgot] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [refused, setRefused] = useState(0);
  const { busy, problem, submit, run } = useWork();
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (refused) form.current?.querySelector("input")?.select();
  }, [refused]);

  if (leaving) return <SignOut onBack={() => setLeaving(false)} />;
  if (forgot) return (
    <Page title="Forgot your master password?" onBack={() => setForgot(false)}>
      <p>We don't have it and can't reset it. Your recovery key lets you choose a new one.</p>
      <p>Sign out here, sign in again, then choose <b>Use your recovery key</b>.</p>
      <button className="button" onClick={() => setLeaving(true)}>Sign out</button>
    </Page>
  );
  return (
    <div className="locked">
      <div className="locked-mark" key={refused} data-refused={refused || undefined} data-busy={busy || undefined}><Mark width={92} /></div>
      <h1 className="hidden">Vault is locked</h1>
      <form ref={form} onSubmit={submit(async () => {
        try {
          await api.unlock(password);
        } catch (e) {
          setRefused((n) => n + 1);
          throw e;
        }
      })}>
        <MasterPassword value={password} onChange={setPassword} autoFocus />
        <Problem>{problem}</Problem>
        <button className="button accent" disabled={busy || !password}>{busy ? "Opening" : "Unlock"}</button>
        {passkey && <button type="button" className="button" disabled={busy} onClick={() => run(api.unlockWithPasskey)}>Unlock with passkey</button>}
      </form>
      <p className="note">{email}<br /><button className="link" onClick={() => setForgot(true)}>Forgot your master password?</button></p>
    </div>
  );
}
