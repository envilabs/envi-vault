// Bringing things from another app, or from a backup.
import { useEffect, useState } from "react";
import { api, type Found, type Kind } from "./api";
import { MasterPassword, Page, Problem, SecretField, useWork } from "./parts";

const apps: [string, string][] = [
  ["Chrome or Edge", "Settings, Google Password Manager (or Passwords), Settings, Download file."],
  ["Safari or Apple Passwords", "On a Mac: Passwords, then File, Export All Items to File."],
  ["Firefox", "Passwords, the menu, then Export Passwords."],
  ["Bitwarden", "Tools, Export vault, file format .json."],
  ["1Password", "File, Export, then 1PUX. This needs the computer app."],
  ["Proton Pass", "Settings, Export, file format ZIP or JSON without PGP."],
  ["LastPass", "Account options, Advanced, Export."],
  ["Dashlane, NordPass or KeePass", "Export as CSV."],
  ["Phone contacts", "Share or export them as a .vcf file."],
];
const one: Record<Kind, [string, string]> = { login: ["password", "passwords"], note: ["note", "notes"], card: ["card", "cards"], phrase: ["secret phrase", "secret phrases"], contact: ["contact", "contacts"] };

export function ImportFile({ onBack, onSaved }: { onBack: () => void; onSaved: (count: number) => void }) {
  const [found, setFound] = useState<Found | null>(null);
  const [password, setPassword] = useState("");
  const { busy, problem, setProblem, run, submit } = useWork();
  useEffect(() => () => void api.forgetFile(), []);
  const again = () => {
    setFound(null);
    setPassword("");
    setProblem("");
  };
  const read = (file: File | undefined) => file && run(async () => setFound(await api.readFile(file)));

  if (found?.locked) return (
    <Page title="Open your backup" onBack={again}>
      <form onSubmit={submit(async () => { setFound(await api.openBackup(password)); setPassword(""); })}>
        <SecretField label="The backup's password" value={password} onChange={setPassword} autoFocus />
        <Problem>{problem}</Problem>
        <button className="button accent" disabled={busy || !password}>{busy ? "Opening" : "Open"}</button>
      </form>
    </Page>
  );
  if (found) {
    const kinds = (Object.entries(found.counts) as [Kind, number][]).filter(([, count]) => count);
    return (
      <Page title={kinds.length ? "Add these?" : "Nothing new"} onBack={again}>
        {kinds.length > 0 && <ul className="counts">{kinds.map(([kind, count]) => <li key={kind}><b>{count}</b> {one[kind][count === 1 ? 0 : 1]}</li>)}</ul>}
        {found.notes.map((note) => <p key={note} className="note">{note}</p>)}
        <form onSubmit={submit(async () => onSaved(await api.saveFile(password || undefined)))}>
          {found.counts.phrase > 0 && <><p>Secret phrases are locked a second time. That takes your master password.</p><MasterPassword value={password} onChange={setPassword} autoFocus /></>}
          <Problem>{problem}</Problem>
          {kinds.length > 0 && <button className="button accent" disabled={busy || (found.counts.phrase > 0 && !password)}>{busy ? "Adding" : "Add them"}</button>}
        </form>
        <p className="note">Delete the file after this. It isn't locked, so anyone who gets it can read everything.</p>
      </Page>
    );
  }
  return (
    <Page title="Import" onBack={onBack}>
      <p>The file is read on this device and never sent anywhere.</p>
      <label className="drop" onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); void read(event.dataTransfer.files[0]); }}>
        <input type="file" disabled={busy} onChange={(event) => { void read(event.target.files?.[0]); event.target.value = ""; }} />
        <b>{busy ? "Reading" : "Choose a file"}</b><span>CSV, JSON, 1PUX, ZIP, VCF, or a Vault backup</span>
      </label>
      <Problem>{problem}</Problem>
      <h2>Where to get the file</h2>
      <dl className="where">{apps.map(([name, how]) => <div key={name}><dt>{name}</dt><dd>{how}</dd></div>)}</dl>
    </Page>
  );
}
