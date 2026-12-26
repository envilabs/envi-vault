// Passwords come from the core, which uses the system's random numbers.
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { Again } from "./icons";
import { Switch } from "./parts";

export function Generator({ onUse, onClose }: { onUse: (password: string) => void; onClose: () => void }) {
  const [words, setWords] = useState(false);
  const [length, setLength] = useState(20);
  const [count, setCount] = useState(5);
  const [digits, setDigits] = useState(true);
  const [signs, setSigns] = useState(true);
  const [made, setMade] = useState("");
  const make = useCallback(() => void api.make(words ? { words: count } : { length, digits, signs }).then(setMade), [words, count, length, digits, signs]);
  useEffect(make, [make]);
  return (
    <div className="generator">
      <div className="made"><output>{[...made].map((letter, index) => <span key={index} data-kind={/\d/.test(letter) ? "digit" : /[a-z]/i.test(letter) ? undefined : "sign"}>{letter}</span>)}</output>
        <button type="button" className="icon" aria-label="Make another" onClick={make}><Again /></button></div>
      <div className="filters" role="group" aria-label="Kind of password">
        <button type="button" aria-pressed={!words} onClick={() => setWords(false)}>Letters</button>
        <button type="button" aria-pressed={words} onClick={() => setWords(true)}>Words</button>
      </div>
      {words ? <label className="slider"><span>{count} words</span><input type="range" min={4} max={10} value={count} onChange={(event) => setCount(+event.target.value)} /></label> : <>
        <label className="slider"><span>{length} characters</span><input type="range" min={8} max={64} value={length} onChange={(event) => setLength(+event.target.value)} /></label>
        <div className="setting"><span className="names"><b>Digits</b></span><Switch on={digits} label="Digits" onChange={setDigits} /></div>
        <div className="setting"><span className="names"><b>Signs</b></span><Switch on={signs} label="Signs" onChange={setSigns} /></div>
      </>}
      <div className="buttons">
        <button type="button" className="button accent" onClick={() => onUse(made)}>Use this password</button>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}
