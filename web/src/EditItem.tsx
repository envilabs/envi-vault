// Adding and changing an item. A protected value that is there already isn't fetched: it is replaced or left alone.
import { type FormEvent, useEffect, useState } from "react";
import { api, type Check, type Given, type Item, type Kind, type Protected } from "./api";
import { Generator } from "./Generator";
import { KindIcon, Plus } from "./icons";
import { Field, MasterPassword, Page, Problem, SecretField, Strength, useWork } from "./parts";

export const kindNames: Record<Kind, string> = { login: "Password", note: "Note", card: "Card", phrase: "Secret phrase", contact: "Contact" };
const kinds = Object.keys(kindNames) as Kind[];

export function EditItem({ id, kind, onBack, onSaved, onRemoved }: { id?: string; kind: Kind; onBack: () => void; onSaved: (id: string) => void; onRemoved?: () => void }) {
  const [given, setGiven] = useState<Given | null>(id ? null : { type: kind, password: kind === "login" ? "" : undefined });
  const [has, setHas] = useState<Protected[]>([]);
  const [master, setMaster] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [making, setMaking] = useState(false);
  const [touched, setTouched] = useState(false);
  const { busy, problem, run } = useWork();

  useEffect(() => {
    if (!id) return;
    // Later news doesn't replace what someone is typing.
    api.item(id).then(({ id: _, createdAt, changedAt, has, old, ending, card, count, ...item }: Item) => {
      setGiven(item);
      setHas(has);
    }, onBack);
  }, [id, onBack]);
  useEffect(() => {
    if (!touched) return;
    const stay = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", stay);
    return () => removeEventListener("beforeunload", stay);
  }, [touched]);
  const words = given?.words;
  useEffect(() => {
    if (!words?.trim()) return setCheck(null);
    let current = true;
    api.checkWords(words).then((checked) => current && setCheck(checked), () => {});
    return () => void (current = false);
  }, [words]);
  if (!given) return <Page title="Edit" onBack={onBack}>{null}</Page>;

  const set = (change: Partial<Given>) => {
    setTouched(true);
    setGiven({ ...given, ...change });
  };
  const leave = () => (!touched || confirm("Leave without saving?")) && onBack();
  const save = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const saved = await api.save(id ?? null, given, given.words === undefined ? undefined : master);
      setTouched(false);
      onSaved(saved);
    });
  };
  const text = (name: "username" | "holder" | "expiry" | "birthday", label: string, more = {}) =>
    <Field label={label} value={given[name] ?? ""} onChange={(value) => set({ [name]: value })} {...more} />;
  const secret = (name: Protected, label: string, more = {}) => has.includes(name) && given[name] === undefined
    ? <Kept label={label} onChange={() => set({ [name]: "" })} />
    : <SecretField label={label} value={given[name] ?? ""} onChange={(value) => set({ [name]: value })} {...more} />;
  const list = (name: "sites" | "addresses" | "phones" | "emails", label: string, more = {}) => <Several label={label} values={given[name] ?? []} onChange={(values) => set({ [name]: values })} {...more} />;
  const known = [given.username ?? "", given.name ?? "", ...(given.sites ?? [])].filter(Boolean);

  return (
    <Page title={id ? "Edit" : `New ${kindNames[given.type].toLowerCase()}`} onBack={leave}>
      {!id && (
        <div className="kinds" role="group" aria-label="Kind">
          {kinds.map((choice) => <button key={choice} type="button" aria-pressed={given.type === choice} onClick={() => { setGiven({ ...given, type: choice, password: choice === "login" ? given.password ?? "" : undefined, words: choice === "phrase" ? given.words ?? "" : undefined }); }}><KindIcon of={choice} />{kindNames[choice]}</button>)}
        </div>
      )}
      <form onSubmit={save}>
        <Field label={given.type === "phrase" ? "Wallet" : given.type === "note" ? "Title" : "Name"} value={given.name ?? ""} onChange={(name) => set({ name })} autoFocus={!id && matchMedia("(pointer: fine)").matches} />
        {given.type === "login" && <>
          {list("sites", "Website", { inputMode: "url", placeholder: "example.com" })}
          {text("username", "Username or email")}
          {secret("password", "Password")}
          {given.password && <Strength password={given.password} known={known} />}
          {given.password !== undefined && (making ? <Generator onUse={(password) => { set({ password }); setMaking(false); }} onClose={() => setMaking(false)} />
            : <button type="button" className="button" onClick={() => setMaking(true)}>Make a strong password</button>)}
        </>}
        {given.type === "card" && <>
          {secret("number", "Card number", { inputMode: "numeric" })}
          {text("holder", "Name on card")}
          <div className="pair">{text("expiry", "Expires", { placeholder: "MM/YY" })}{secret("code", "Security code", { inputMode: "numeric" })}</div>
          {secret("pin", "PIN", { inputMode: "numeric" })}
        </>}
        {given.type === "phrase" && <>
          {given.words === undefined ? <Kept label="Words" onChange={() => set({ words: "" })} /> : <>
            <Field label="Words" long value={given.words} onChange={(words) => set({ words })} placeholder="All the words, in order" />
            {check && <p className={check.state === "good" ? "note" : "warning"} role="status">{tellCheck(check)}</p>}
            <SecretField label="Extra passphrase, if the wallet has one" value={given.passphrase ?? ""} onChange={(passphrase) => set({ passphrase })} />
          </>}
          {list("addresses", "Public address")}
        </>}
        {given.type === "contact" && <>
          {list("phones", "Phone", { inputMode: "tel" })}
          {list("emails", "Email", { inputMode: "email" })}
          <Field label="Address" long value={given.address ?? ""} onChange={(address) => set({ address })} />
          {text("birthday", "Birthday", { type: "date" })}
        </>}
        <Field label={given.type === "note" ? "Note" : "Notes"} long value={given.notes ?? ""} onChange={(notes) => set({ notes })} />
        {given.words !== undefined && <MasterPassword value={master} onChange={setMaster} />}
        <Problem>{problem}</Problem>
        <button className="button accent" disabled={busy || (given.words !== undefined && !master)}>{busy ? "Saving" : check && check.state !== "good" ? "Save anyway" : "Save"}</button>
      </form>
      {id && onRemoved && <button className="button danger" disabled={busy} onClick={() => run(async () => { await api.remove(id); onRemoved(); })}>Delete</button>}
    </Page>
  );
}

function tellCheck(check: Check) {
  switch (check.state) {
    case "good": return "The words fit together. No typing mistake.";
    case "unknown": return `Word ${check.number} isn't in the list most wallets use. Check its spelling.`;
    case "mistake": return "All words are known, but they don't fit together. One may be wrong or in the wrong place.";
    case "count": return `That's ${check.count} words. Most wallets use 12 or 24.`;
  }
}

const Kept = ({ label, onChange }: { label: string; onChange: () => void }) => (
  <div className="field">
    <span>{label}</span>
    <span className="with"><span className="dots">••••••••••</span><button type="button" className="button" aria-label={`Change ${label.toLowerCase()}`} onClick={onChange}>Change</button></span>
  </div>
);

function Several({ label, values, onChange, ...more }: { label: string; values: string[]; onChange: (values: string[]) => void; inputMode?: "tel" | "email" | "url"; placeholder?: string }) {
  const shown = values.length ? values : [""];
  return (
    <div className="several">
      {shown.map((value, index) => <Field key={index} label={index ? `${label} ${index + 1}` : label} value={value} onChange={(next) => onChange(shown.map((old, at) => (at === index ? next : old)))} {...more}>
        {index === shown.length - 1 && value && <button type="button" className="icon" aria-label={`Add another ${label.toLowerCase()}`} onClick={() => onChange([...shown, ""])}><Plus /></button>}
      </Field>)}
    </div>
  );
}
