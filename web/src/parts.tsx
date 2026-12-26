// The small pieces every screen is made of.
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { api, says } from "./api";
import { Back, Copy, Done, Eye, EyeOff, Forward } from "./icons";

/** The frame around a screen: a back button, a title and the content. */
export function Page({ title, onBack, action, children }: { title: ReactNode; onBack?: () => void; action?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    if (!onBack) return;
    const leave = (event: KeyboardEvent) => event.key === "Escape" && !event.defaultPrevented && onBack();
    addEventListener("keydown", leave);
    return () => removeEventListener("keydown", leave);
  }, [onBack]);
  return (
    <main className="page">
      <div className="title">
        {onBack && <button className="icon back" onClick={onBack} aria-label="Back"><Back /></button>}
        <h1>{title}</h1>
        {action}
      </div>
      {children}
    </main>
  );
}

type FieldProps = { label: string; value: string; onChange: (value: string) => void; type?: string; placeholder?: string; autoFocus?: boolean; long?: boolean; inputMode?: "numeric" | "tel" | "email" | "url"; children?: ReactNode };
export function Field({ label, value, onChange, long, children, ...rest }: FieldProps) {
  const same = { ...rest, value, "aria-label": label, spellCheck: false, autoComplete: "off", autoCapitalize: "off", autoCorrect: "off" };
  return (
    <label className="field">
      <span>{label}</span>
      {long ? <textarea {...same} rows={4} onChange={(event) => onChange(event.target.value)} /> : <span className="with"><input {...same} onChange={(event) => onChange(event.target.value)} />{children}</span>}
    </label>
  );
}

/** A field whose letters are dots until someone asks to see them. */
export function SecretField(props: Omit<FieldProps, "type" | "children"> & { children?: ReactNode }) {
  const [shown, setShown] = useState(false);
  return (
    <Field {...props} type={shown ? "text" : "password"}>
      {props.children}
      <button type="button" className="icon" aria-label={shown ? `Hide ${props.label}` : `Show ${props.label}`} onClick={() => setShown(!shown)}>{shown ? <EyeOff /> : <Eye />}</button>
    </Field>
  );
}

/** Runs one thing at a time, and keeps what went wrong to show it. */
export function useWork() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem("");
    try {
      await work();
    } catch (problem) {
      if (here.current) setProblem(says(problem));
    }
    if (here.current) setBusy(false);
  }
  const submit = (work: () => Promise<unknown>) => (event: FormEvent) => {
    event.preventDefault();
    void run(work);
  };
  return { busy, problem, setProblem, run, submit };
}

export const Problem = ({ children }: { children: ReactNode }) => <p className="problem" role="alert">{children}</p>;

export function CopyButton({ what, copy, onProblem }: { what: string; copy: () => Promise<void>; onProblem?: (text: string) => void }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <button type="button" className="icon copy" data-done={done || undefined} aria-label={done ? `${what} copied` : `Copy ${what}`} onClick={(event) => { event.stopPropagation(); copy().then(() => setDone(true), (problem) => onProblem?.(says(problem))); }}>
      {done ? <Done /> : <Copy />}
    </button>
  );
}

const levels = ["Guessed at once", "Guessed quickly", "Weak", "Strong", "Very strong"];
/** How hard a password is to guess, while someone types it. */
export function Strength({ password, known }: { password: string; known?: string[] }) {
  const [level, setLevel] = useState(0);
  const words = known?.join("\n") ?? "";
  useEffect(() => {
    let current = true;
    if (password) api.strength(password, words.split("\n").filter(Boolean)).then((level) => current && setLevel(level), () => {});
    return () => void (current = false);
  }, [password, words]);
  return (
    <div className="strength" data-level={password ? level : undefined}>
      <span aria-hidden="true"><i /><i /><i /><i /></span>
      <small role="status">{password && levels[level]}</small>
    </div>
  );
}

const SHORTEST = 12;
/** A new password that guards many things, typed twice. */
export function NewPassword({ label, button, busy, problem, onSet }: { label: string; button: string; busy: boolean; problem: string; onSet: (password: string) => void }) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [say, setSay] = useState("");
  return (
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (password.length < SHORTEST) return setSay(`Use at least ${SHORTEST} characters.`);
      if ((await api.strength(password)) < 3) return setSay("That's too easy to guess. Four or more random words work well.");
      if (password !== again) return setSay("The two passwords aren't the same.");
      setSay("");
      onSet(password);
    }}>
      <SecretField label={label} value={password} onChange={setPassword} autoFocus />
      <Strength password={password} />
      <SecretField label="Type it again" value={again} onChange={setAgain} />
      <Problem>{say || problem}</Problem>
      <button className="button accent" disabled={busy || !password || !again}>{busy ? "Working" : button}</button>
    </form>
  );
}

export function MasterPassword({ value, onChange, autoFocus }: { value: string; onChange: (value: string) => void; autoFocus?: boolean }) {
  return <SecretField label="Master password" value={value} onChange={onChange} autoFocus={autoFocus} />;
}

export function Setting({ name, about, problem, children, onOpen }: { name: string; about?: string; problem?: boolean; children?: ReactNode; onOpen?: () => void }) {
  const names = <span className="names"><b>{name}</b>{about && <span className={problem ? "problem" : undefined}>{about}</span>}</span>;
  return onOpen ? <button className="setting" onClick={onOpen}>{names}<Forward /></button> : <div className="setting">{names}{children}</div>;
}

export function Switch({ on, label, disabled, onChange }: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return <button type="button" className="switch" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}><i /></button>;
}

export const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

/** The one time a recovery key is shown. */
export function Recovery({ code, button, problem, busy, onSaved }: { code: string; button: string; problem?: string; busy?: boolean; onSaved: () => void }) {
  const [saved, setSaved] = useState(false);
  const [say, setSay] = useState("");
  return (
    <>
      <p>If you forget your master password or lose every device, only this key opens your Vault. We don't have it and can't replace it.</p>
      <output className="long-code">{code.split(/(?<=-)/).map((group, index) => <span key={index}>{group}</span>)}</output>
      <div className="buttons">
        <button className="button" onClick={() => api.copyText(code).then(() => setSay("Copied"), (problem) => setSay(says(problem)))}>{say || "Copy"}</button>
        <button className="button" onClick={() => print()}>Print</button>
      </div>
      <p className="note">Keep it on paper, somewhere safe. Anyone who has it and gets into your Envi account can open your Vault.</p>
      <label className="check"><input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />I saved my recovery key</label>
      <Problem>{problem}</Problem>
      <button className="button accent" disabled={!saved || busy} onClick={onSaved}>{button}</button>
    </>
  );
}
