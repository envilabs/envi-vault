// Signing out takes the Vault off this browser, so it says first what that means.
import { useEffect, useState } from "react";
import { api } from "./api";
import { Page, Problem, useWork } from "./parts";

export function SignOut({ onBack }: { onBack: () => void }) {
  const [unsent, setUnsent] = useState<number | null>();
  const { problem, run, busy } = useWork();
  useEffect(() => void api.unsent().then(setUnsent, () => setUnsent(null)), []);
  return (
    <Page title="Sign out" onBack={onBack}>
      <p>This takes your Vault off this browser. It stays in your Envi account and on your other devices.</p>
      <p>To get it back here, you need another device that has it, or your recovery key.</p>
      {unsent === null && <p className="note">Vault is locked, so we can't tell whether every change was sent. Unlock it first to be sure.</p>}
      {!!unsent && <p className="problem">{unsent === 1 ? "1 change is only in this browser. It will be lost." : `${unsent} changes are only in this browser. They will be lost.`}</p>}
      <Problem>{problem}</Problem>
      <button className="button danger" disabled={unsent === undefined || busy} onClick={() => run(api.signOut)}>{unsent === undefined ? "Checking for unsent changes" : "Sign out"}</button>
    </Page>
  );
}
