// One open item. Protected values stay in the worker until someone asks for one.
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { api, type Item, type Line, type Protected, says, type Words } from "./api";
import type { Tell } from "./App";
import { Badge } from "./Badge";
import { Edit, Eye, EyeOff } from "./icons";
import { CopyButton, day, MasterPassword, Page, Problem, useWork } from "./parts";

const HIDE_AFTER = 60_000;
/** A value on the screen goes away again by itself. */
function useShown<T>() {
  const [shown, setShown] = useState<T | null>(null);
  useEffect(() => {
    if (shown === null) return;
    const timer = setTimeout(() => setShown(null), HIDE_AFTER);
    return () => clearTimeout(timer);
  }, [shown]);
  return [shown, setShown] as const;
}

export function ItemView({ id, line, onBack, onEdit, tell }: { id: string; line: Line; onBack: () => void; onEdit: () => void; tell: Tell }) {
  const [item, setItem] = useState<Item | null>(null);
  const [warning, setWarning] = useState("");
  const load = useCallback(() => {
    api.item(id).then(setItem, () => {});
    if (line.type === "login") {
      api.health().then(({ weak, reused }) => {
        const others = (reused.find((group) => group.includes(id))?.length ?? 1) - 1;
        setWarning(others ? `${others === 1 ? "Another item uses" : `${others} other items use`} the same password.` : weak.includes(id) ? "This password is easy to guess." : "");
      }, () => {});
    }
  }, [id, line.type]);
  useEffect(() => {
    load();
    return api.on("changed", load);
  }, [load]);
  if (!item) return <Page title={line.name} onBack={onBack}>{null}</Page>;

  const secret = (which: string, label: string) => <Secret key={which} id={id} which={which} label={label} tell={tell} version={item.changedAt} />;
  const text = (label: string, value: string, link?: string) => value && <Row key={label + value} label={label} copy={() => api.copyText(value)} tell={tell}>{link ? <a href={link} target="_blank" rel="noreferrer noopener">{value}</a> : value}</Row>;
  const host = (site: string) => site.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  const extra = ([["number", "Number"], ["code", "Security code"], ["pin", "PIN"]] as [Protected, string][]).filter(([which]) => item.has.includes(which));

  return (
    <Page title={<><Badge of={line} /><span>{item.name}</span></>} onBack={onBack} action={<button className="icon" onClick={onEdit} aria-label="Edit" title="Edit"><Edit /></button>}>
      {warning && <p className="warning">{warning}</p>}
      {item.type === "card" && <CardFace item={item} />}
      {item.type === "phrase" && <Phrase item={item} tell={tell} />}
      <dl className="rows">
        {text("Username", item.username)}
        {item.has.includes("password") && secret("password", "Password")}
        {item.sites.map((site) => text("Website", host(site), site))}
        {text("Name on card", item.holder)}
        {text("Expires", item.expiry)}
        {extra.map(([which, label]) => secret(which, label))}
        {item.addresses.map((address) => text("Public address", address))}
        {item.phones.map((phone) => text("Phone", phone, `tel:${phone.replace(/[^\d+]/g, "")}`))}
        {item.emails.map((email) => text("Email", email, `mailto:${encodeURIComponent(email)}`))}
        {text("Address", item.address)}
        {text("Birthday", item.birthday)}
      </dl>
      {item.notes && <div className="text">{item.type !== "note" && <h2>Notes</h2>}<p>{item.notes}</p></div>}
      {item.old.length > 0 && (
        <details>
          <summary>Old passwords</summary>
          <dl className="rows">{item.old.map((until, index) => secret(`old ${index}`, `Until ${day(until)}`))}</dl>
        </details>
      )}
      <p className="note end">Last changed {day(item.changedAt)}</p>
    </Page>
  );
}

function Row({ label, copy, tell, children, action }: { label: string; copy: () => Promise<void>; tell: Tell; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="value">
      <dt>{label}</dt>
      <dd>{children}</dd>
      {action}
      <CopyButton what={label.toLowerCase()} copy={copy} onProblem={tell} />
    </div>
  );
}

function Secret({ id, which, label, tell, version }: { id: string; which: string; label: string; tell: Tell; version: number }) {
  const [shown, setShown] = useShown<string>();
  // Someone may have changed it on another device.
  useEffect(() => setShown(null), [version, setShown]);
  return (
    <Row label={label} copy={() => api.copyField(id, which)} tell={tell} action={
      <button className="icon" aria-label={shown === null ? `Show ${label.toLowerCase()}` : `Hide ${label.toLowerCase()}`} onClick={() => (shown === null ? api.field(id, which).then(setShown, (problem) => tell(says(problem))) : setShown(null))}>
        {shown === null ? <Eye /> : <EyeOff />}
      </button>
    }>
      {shown === null ? <span className="dots">••••••••••</span> : <code>{which === "number" ? shown.replace(/(.{4})(?=.)/g, "$1 ") : shown}</code>}
    </Row>
  );
}

const CardFace = ({ item }: { item: Item }) => (
  <div className="card-face" aria-hidden="true">
    <span>{item.card}</span>
    <b>{item.ending && <><i>••••</i><i>••••</i><i>••••</i></>}<i>{item.ending || "••••"}</i></b>
    <span>{item.holder}</span><span>{item.expiry}</span>
  </div>
);

function Phrase({ item, tell }: { item: Item; tell: Tell }) {
  const [password, setPassword] = useState("");
  const [shown, setShown] = useShown<Words>();
  const { busy, problem, submit } = useWork();
  useEffect(() => setShown(null), [item.changedAt, setShown]);
  if (!shown) return (
    <form className="sealed" onSubmit={submit(async () => { setShown(await api.words(item.id, password)); setPassword(""); })}>
      <p>{item.count === 1 ? "A key" : `${item.count} words`}, locked a second time. Check that nobody can see your screen.</p>
      <MasterPassword value={password} onChange={setPassword} />
      <Problem>{problem}</Problem>
      <button className="button accent" disabled={busy || !password}>{busy ? "Opening" : "Show words"}</button>
    </form>
  );
  const words = shown.words.split(" ");
  return (
    <div className="shown">
      {words.length > 1 ? <ol className="phrase">{words.map((word, index) => <li key={index}><span>{word}</span></li>)}</ol> : <output className="long-code">{shown.words}</output>}
      {shown.passphrase && <p>Extra passphrase: <code>{shown.passphrase}</code></p>}
      <div className="buttons">
        <button className="button" onClick={() => setShown(null)}>Hide</button>
        <button className="button" onClick={() => api.copyText(shown.words, true).then(() => tell("Copied. Other apps on this device could read it."), (problem) => tell(says(problem)))}>Copy</button>
      </div>
      <p className="note">Keep a copy on paper too. For large amounts, use a hardware wallet and keep its words off every computer.</p>
    </div>
  );
}
