// The open Vault: the list on one side, and what someone chose on the other. A phone shows one of them at a time.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type Kind, type Line, says } from "./api";
import { Badge } from "./Badge";
import { EditItem } from "./EditItem";
import { Lock, Mark, Plus, Search, Sliders } from "./icons";
import { ItemView } from "./ItemView";
import { ImportFile } from "./ImportFile";
import { CopyButton, day } from "./parts";
import { Settings, type Part, SettingsPart } from "./Settings";

export type View = { at: "home" } | { at: "item"; id: string } | { at: "edit"; id: string } | { at: "new"; kind: Kind } | { at: "settings" } | { at: "import" } | { at: "part"; part: Part };
export type Tell = (text: string, undo?: () => Promise<unknown>) => void;

const HOME: View = { at: "home" };
/** The browser's own back button works, and a reload comes back to the same place. Only ids are kept there. */
const placeNow = () => (history.state?.view as View | undefined) ?? HOME;

const filters: [Kind | "all", string][] = [["all", "All"], ["login", "Passwords"], ["note", "Notes"], ["card", "Cards"], ["phrase", "Phrases"], ["contact", "Contacts"]];
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function App() {
  const [items, setItems] = useState<Line[] | null>(null);
  const [eraseAt, setEraseAt] = useState<number | null>(null);
  const [view, setView] = useState<View>(placeNow);
  const [filter, setFilter] = useState<Kind | "all">("all");
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState<{ text: string; undo?: () => Promise<unknown> } | null>(null);

  const go = useCallback((to: View, instead = false) => {
    history[instead ? "replaceState" : "pushState"]({ view: to, inside: !instead || history.state?.inside }, "");
    setView(to);
  }, []);
  // Going back takes a moment. A second tap before that would leave the app.
  const leaving = useRef(false);
  const back = useCallback(() => {
    if (leaving.current) return;
    if (!history.state?.inside) return go(HOME, true);
    leaving.current = true;
    history.back();
    // Browsers may drop the step when they are busy. The button has to work again then.
    setTimeout(() => (leaving.current = false), 500);
  }, [go]);
  const tell: Tell = useCallback((text, undo) => setToast({ text, undo }), []);

  const load = useCallback(() => api.list().then((listed) => { setItems(listed.items); setEraseAt(listed.eraseAt); }, () => {}), []);
  useEffect(() => {
    void load();
    const stop = [api.on("changed", load), api.on("synced", load)];
    const moved = () => {
      leaving.current = false;
      setView(placeNow());
    };
    addEventListener("popstate", moved);
    return () => {
      stop.forEach((unsubscribe) => unsubscribe());
      removeEventListener("popstate", moved);
    };
  }, [load]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.undo ? 7000 : 4000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      const typing = (event.target as HTMLElement).closest("input, textarea, select");
      if (event.key === "/" && !typing) {
        event.preventDefault();
        document.querySelector<HTMLInputElement>(".search input")?.focus();
      }
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, []);

  const found = useMemo(() => {
    const words = plain(query).split(/\s+/).filter(Boolean);
    return (items ?? []).filter((item) => {
      const searchable = plain(`${item.name} ${item.about} ${item.words}`);
      return (filter === "all" || item.type === filter) && words.every((word) => searchable.includes(word));
    });
  }, [items, filter, query]);

  if (!items) return null;
  const add = () => go({ at: "new", kind: filter === "all" ? "login" : filter });
  const chosen = view.at === "item" || view.at === "edit" ? items.find((item) => item.id === view.id) : undefined;
  const removed = (line: { id: string; name: string }) => {
    go(HOME, true);
    tell(`${line.name} moved to Recently deleted`, () => api.restore(line.id));
  };

  let open;
  if (view.at === "new") open = <EditItem key="new" kind={view.kind} onBack={back} onSaved={(id) => go({ at: "item", id }, true)} />;
  else if (view.at === "settings") open = <Settings onBack={back} onOpen={(part) => go(part === "import" ? { at: "import" } : { at: "part", part })} tell={tell} />;
  else if (view.at === "part") open = <SettingsPart key={view.part} part={view.part} onBack={back} onItem={(id) => go({ at: "item", id })} tell={tell} />;
  else if (view.at === "import") open = <ImportFile onBack={back} onSaved={(count) => { go(HOME, true); tell(count === 1 ? "1 item added" : `${count} items added`); }} />;
  else if (chosen && view.at === "edit") open = <EditItem key={chosen.id} id={chosen.id} kind={chosen.type} onBack={back} onSaved={back} onRemoved={() => removed(chosen)} />;
  else if (chosen) open = <ItemView key={chosen.id} id={chosen.id} line={chosen} onBack={back} onEdit={() => go({ at: "edit", id: chosen.id })} tell={tell} />;

  return (
    <div className="vault" data-open={open ? "" : undefined}>
      <div className="side">
        <header>
          <Mark width={26} /><b>Vault</b>
          <button className="icon" aria-label="Lock" title="Lock" onClick={() => api.lock()}><Lock /></button>
          <button className="icon" aria-label="Settings" title="Settings" onClick={() => go({ at: "settings" })}><Sliders /></button>
          <button className="icon add" aria-label="Add an item" title="Add an item" onClick={add}><Plus /></button>
        </header>
        <label className="search"><Search /><input type="search" placeholder="Search" aria-label="Search" value={query} onChange={(event) => setQuery(event.target.value)} spellCheck={false} autoComplete="off" /></label>
        <nav className="filters" aria-label="Kinds">
          {filters.map(([kind, name]) => <button key={kind} aria-pressed={filter === kind} onClick={() => setFilter(kind)}>{name}</button>)}
        </nav>
        {eraseAt && (
          <div className="alarm" role="alert">
            <p>Someone signed in to your Envi account asked to delete this Vault. It goes on {day(eraseAt / 1000)}.</p>
            <button className="button" onClick={() => api.keep().then(() => tell("Your Vault stays"), (problem) => tell(says(problem)))}>Keep my Vault</button>
          </div>
        )}
        {found.length ? (
          <ul className="list">
            {found.map((line) => (
              <li key={line.id} data-chosen={(chosen?.id === line.id) || undefined}>
                <button className="row" onClick={() => go({ at: "item", id: line.id }, view.at === "item")}>
                  <Badge of={line} />
                  <span className="names"><b>{line.name}</b><span>{line.about}</span></span>
                </button>
                {line.type === "login" && <CopyButton what="password" copy={() => api.copyField(line.id, "password")} onProblem={tell} />}
              </li>
            ))}
          </ul>
        ) : items.length ? <p className="nothing">{query ? "Nothing found" : "Nothing here yet"}</p> : (
          <div className="nothing first">
            <h1>Your Vault is empty</h1>
            <p>Bring your passwords from another app, or add one yourself.</p>
            <button className="button accent" onClick={() => go({ at: "import" })}>Import from another app</button>
            <button className="button" onClick={add}>Add an item</button>
          </div>
        )}
      </div>
      <div className="open">{open ?? <div className="rest"><Mark width={120} /></div>}</div>
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && <button onClick={() => { void toast.undo!().catch((problem) => tell(says(problem))); setToast(null); }}>Undo</button>}
        </div>
      )}
    </div>
  );
}
