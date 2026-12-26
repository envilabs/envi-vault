import { useCallback, useEffect, useState } from "react";
import { api, type Line, says, type Settings as All } from "./api";
import type { Tell } from "./App";
import { Badge } from "./Badge";
import { InstallSetting } from "./Install";
import { day, Field, MasterPassword, NewPassword, Page, Problem, Recovery, SecretField, Setting, Switch, useWork } from "./parts";
import { SignOut } from "./SignOut";

export type Part = "device" | "password" | "recovery" | "passkey" | "backup" | "health" | "trash" | "sign out" | "delete";
const lockChoices = [1, 5, 15, 60];
const ago = (seconds: number) => {
  const minutes = Math.floor((Date.now() / 1000 - seconds) / 60);
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : `on ${day(seconds)}`;
};

export function Settings({ onBack, onOpen, tell }: { onBack: () => void; onOpen: (part: Part | "import") => void; tell: Tell }) {
  const [all, setAll] = useState<All | null>(null);
  const load = useCallback(() => api.settings().then(setAll, () => {}), []);
  useEffect(() => {
    void load();
    return api.on("synced", load);
  }, [load]);
  // Back works from the first moment, also while this is still loading.
  if (!all) return <Page title="Settings" onBack={onBack}>{null}</Page>;
  const change = (work: Promise<unknown>) => void work.then(load, (problem) => tell(says(problem)));
  return (
    <Page title="Settings" onBack={onBack}>
      <section>
        <Setting name={all.person?.username ?? all.person?.email ?? "Sync"} problem={!!all.problem}
          about={all.problem ?? (all.syncedAt ? `Up to date, checked ${ago(all.syncedAt)}` : "Syncing")}>
          {all.signedOut && <button className="button" onClick={api.signIn}>Sign in</button>}
        </Setting>
        <Setting name="Add a device" onOpen={() => onOpen("device")} />
        <InstallSetting />
      </section>
      <section>
        <h2>Lock</h2>
        <Setting name="Lock after">
          <select aria-label="Lock after" value={all.lockAfter} onChange={(event) => change(api.setLockAfter(+event.target.value))}>
            {lockChoices.map((choice) => <option key={choice} value={choice}>{choice === 60 ? "1 hour" : choice === 1 ? "1 minute" : `${choice} minutes`}</option>)}
          </select>
        </Setting>
        {(all.canPasskey || all.passkey) && (
          <Setting name="Unlock with a passkey" about="Your face, fingerprint or device PIN. Secret phrases still need your master password.">
            <Switch on={all.passkey} label="Unlock with a passkey" onChange={(on) => (on ? onOpen("passkey") : change(api.stopPasskey()))} />
          </Setting>
        )}
        <Setting name="Change master password" onOpen={() => onOpen("password")} />
        <Setting name="New recovery key" onOpen={() => onOpen("recovery")} />
      </section>
      <section>
        <h2>Items</h2>
        <Setting name="Weak and shared passwords" onOpen={() => onOpen("health")} />
        <Setting name="Import from another app" onOpen={() => onOpen("import")} />
        <Setting name="Backup and export" onOpen={() => onOpen("backup")} />
        <Setting name="Recently deleted" onOpen={() => onOpen("trash")} />
      </section>
      <section>
        <Setting name="Sign out" onOpen={() => onOpen("sign out")} />
        <Setting name="Delete my Vault" onOpen={() => onOpen("delete")} />
      </section>
      <p className="note end">Version {__VERSION__}, beta. <a className="link" href="https://envisecrets.com/docs/vault/security" target="_blank" rel="noreferrer">What Vault can and can't stop</a></p>
    </Page>
  );
}

type Props = { onBack: () => void; onItem: (id: string) => void; tell: Tell };

export function SettingsPart({ part, ...props }: Props & { part: Part }) {
  switch (part) {
    case "device": return <AddDevice {...props} />;
    case "password": return <ChangePassword {...props} />;
    case "recovery": return <NewRecovery {...props} />;
    case "passkey": return <AddPasskey {...props} />;
    case "backup": return <Backup {...props} />;
    case "health": return <Health {...props} />;
    case "trash": return <Trash {...props} />;
    case "sign out": return <SignOut {...props} />;
    case "delete": return <Delete {...props} />;
  }
}

function AddDevice({ onBack, tell }: Props) {
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const { busy, problem, submit } = useWork();
  return (
    <Page title="Add a device" onBack={onBack}>
      <p>Open <b>vault.envisecrets.com</b> on the other device and sign in with the same Envi account. It shows a code.</p>
      <form onSubmit={submit(async () => { await api.letIn(code, password); tell("Done. Finish on the other device."); onBack(); })}>
        <Field label="Code on the other device" value={code} onChange={setCode} autoFocus />
        <MasterPassword value={password} onChange={setPassword} />
        <Problem>{problem}</Problem>
        <button className="button accent" disabled={busy || !code.trim() || !password}>{busy ? "Working" : "Add device"}</button>
      </form>
      <p className="note">This gives that device everything in your Vault. Only type a code from a device you are holding, never one that someone sent you.</p>
    </Page>
  );
}

function ChangePassword({ onBack, tell }: Props) {
  const [password, setPassword] = useState("");
  const { busy, problem, run } = useWork();
  return (
    <Page title="Change master password" onBack={onBack}>
      <MasterPassword value={password} onChange={setPassword} autoFocus />
      <NewPassword label="New master password" button="Change it" busy={busy} problem={problem} onSet={(next) => run(async () => { await api.changePassword(password, next); tell("Master password changed"); onBack(); })} />
      <p className="note">Your other devices take the new one the next time they open and sync. Until then they open with the old one.</p>
    </Page>
  );
}

function NewRecovery({ onBack }: Props) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const { busy, problem, submit } = useWork();
  if (code) return <Page title="Save your recovery key"><Recovery code={code} button="Done" onSaved={onBack} /></Page>;
  return (
    <Page title="New recovery key" onBack={onBack}>
      <p>Make one if you lost yours, or if someone may have seen it. The old one stops working at once.</p>
      <form onSubmit={submit(async () => setCode(await api.newRecovery(password)))}>
        <MasterPassword value={password} onChange={setPassword} autoFocus />
        <Problem>{problem}</Problem>
        <button className="button accent" disabled={busy || !password}>{busy ? "Working" : "Make a new recovery key"}</button>
      </form>
    </Page>
  );
}

function AddPasskey({ onBack, tell }: Props) {
  const [password, setPassword] = useState("");
  const { busy, problem, submit } = useWork();
  return (
    <Page title="Unlock with a passkey" onBack={onBack}>
      <p>Opens Vault on this device with your face, fingerprint or device PIN. Everyone who can unlock this device that way can open it.</p>
      <form onSubmit={submit(async () => { await api.usePasskey(password); tell("Passkey added"); onBack(); })}>
        <MasterPassword value={password} onChange={setPassword} autoFocus />
        <Problem>{problem}</Problem>
        <button className="button accent" disabled={busy || !password}>Add a passkey</button>
      </form>
    </Page>
  );
}

function Backup({ onBack }: Props) {
  const [password, setPassword] = useState("");
  const [file, setFile] = useState("");
  const [plain, setPlain] = useState(false);
  const [phrases, setPhrases] = useState(false);
  const locked = useWork();
  const open = useWork();
  return (
    <Page title="Backup and export" onBack={onBack}>
      <form onSubmit={(e) => e.preventDefault()}><MasterPassword value={password} onChange={setPassword} autoFocus /></form>
      <section>
        <h2>Locked backup</h2>
        <p>One file with everything, secret phrases too. Only its own password opens it.</p>
        <form onSubmit={locked.submit(async () => { await api.backup(password, file); setFile(""); })}>
          <SecretField label="A password for the file" value={file} onChange={setFile} />
          <Problem>{locked.problem}</Problem>
          <button className="button accent" disabled={locked.busy || !password || !file}>{locked.busy ? "Locking" : "Save backup"}</button>
        </form>
      </section>
      <section>
        <h2>Move to another app</h2>
        <p>A JSON file that Bitwarden and most other password managers read. It isn't locked: anyone who gets it can read it.</p>
        <label className="check"><input type="checkbox" checked={phrases} onChange={(e) => setPhrases(e.target.checked)} />Include secret phrases</label>
        <label className="check"><input type="checkbox" checked={plain} onChange={(e) => setPlain(e.target.checked)} />I'll delete the file when I'm done</label>
        <Problem>{open.problem}</Problem>
        <button className="button" disabled={open.busy || !password || !plain} onClick={() => open.run(() => api.export(password, phrases))}>Save file that isn't locked</button>
      </section>
    </Page>
  );
}

function Lines({ lines, onItem }: { lines: Line[]; onItem: (id: string) => void }) {
  return <ul className="list">{lines.map((line) => <li key={line.id}><button className="row" onClick={() => onItem(line.id)}><Badge of={line} /><span className="names"><b>{line.name}</b><span>{line.about}</span></span></button></li>)}</ul>;
}

function Health({ onBack, onItem }: Props) {
  const [found, setFound] = useState<{ weak: Line[]; reused: Line[][] } | null>(null);
  useEffect(() => {
    void Promise.all([api.health(), api.list()]).then(([{ weak, reused }, { items }]) => {
      const lines = (ids: string[]) => items.filter((item) => ids.includes(item.id));
      setFound({ weak: lines(weak), reused: reused.map(lines) });
    }, () => {});
  }, []);
  return (
    <Page title="Weak and shared passwords" onBack={onBack}>
      {!found ? <p className="note">Checking</p> : !found.weak.length && !found.reused.length ? <p>None found. Every password is hard to guess and used once.</p> : <>
        {found.weak.length > 0 && <section><h2>Easy to guess</h2><Lines lines={found.weak} onItem={onItem} /></section>}
        {found.reused.map((group) => <section key={group[0]?.id}><h2>{group.length} with the same password</h2><Lines lines={group} onItem={onItem} /></section>)}
      </>}
      <p className="note">Checked on this device. Nothing is sent.</p>
    </Page>
  );
}

function Trash({ onBack }: Props) {
  const [lines, setLines] = useState<Line[] | null>(null);
  const { problem, run } = useWork();
  const load = useCallback(() => api.trash().then(setLines, () => {}), []);
  useEffect(() => {
    void load();
    return api.on("changed", load);
  }, [load]);
  return (
    <Page title="Recently deleted" onBack={onBack}>
      <p>{lines?.length ? "Items stay here for 30 days." : "Nothing here. Deleted items stay here for 30 days."}</p>
      <Problem>{problem}</Problem>
      <ul className="plain">
        {lines?.map((line) => (
          <li key={line.id}>
            <Badge of={line} />
            <span className="names"><b>{line.name}</b><span>{line.about}</span></span>
            <button className="button" onClick={() => run(() => api.restore(line.id))}>Restore</button>
            <button className="button danger" onClick={() => confirm(`Delete ${line.name} for good? This can't be undone.`) && run(() => api.delete(line.id))}>Delete</button>
          </li>
        ))}
      </ul>
    </Page>
  );
}

function Delete({ onBack }: Props) {
  const [password, setPassword] = useState("");
  const [sure, setSure] = useState(false);
  const { busy, problem, submit } = useWork();
  return (
    <Page title="Delete my Vault" onBack={onBack}>
      <p>This deletes everything in your Vault from our servers and this browser at once. Nobody can bring it back. Your Envi account stays.</p>
      <p>Other devices keep what they have until you sign out there.</p>
      <form onSubmit={submit(() => api.deleteVault(password))}>
        <MasterPassword value={password} onChange={setPassword} />
        <label className="check"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />I have a backup, or I don't need one</label>
        <Problem>{problem}</Problem>
        <button className="button danger" disabled={busy || !password || !sure}>{busy ? "Deleting" : "Delete everything for good"}</button>
      </form>
    </Page>
  );
}
