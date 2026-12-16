"use client";

import { useRef, useState } from "react";
import { useFormStatus } from "react-dom";

/**
 * e186: Ablagefläche für eine Datei – hineinziehen oder anklicken – mit dem Knopf zum Absenden, der erst mit einer
 * gewählten Datei aktiv wird. Darunter liegt ein gewöhnliches Dateifeld: Das Formular geht auch per Tastatur.
 * data-enh nimmt das Feld von der allgemeinen Dateifeld-Beschriftung (FileInputs) aus – die Fläche ist die Beschriftung.
 */
export function FileDrop({ name, accept, label, hint, submit, busy }: { name: string; accept: string; label: string; hint: string; submit: string; busy: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [file, setFile] = useState<{ name: string; kb: number } | null>(null);
  const { pending } = useFormStatus();
  const take = (f: File | undefined) => {
    setFile(f ? { name: f.name, kb: Math.max(1, Math.round(f.size / 1024)) } : null);
    // gleich weiter zu Schritt 2: die Datei wird sofort hochgeladen und gelesen – der Knopf bleibt als Rückfallweg
    if (f) setTimeout(() => ref.current?.form?.requestSubmit(), 0);
  };
  return (
    <div className="space-y-3">
      <label
        className="filedrop"
        data-over={over || undefined}
        data-ready={file ? "1" : undefined}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const f = e.dataTransfer.files;
          if (f.length && ref.current) { ref.current.files = f; take(f[0]); }
        }}
      >
        <input ref={ref} className="filedrop-input file-native" data-enh="1" type="file" name={name} required accept={accept} aria-label={label} onChange={(e) => take(e.target.files?.[0])} />
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: file ? "var(--brand-green)" : "var(--accent)" }}>{file ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <path d="M12 16V4M7 9l5-5 5 5M5 20h14" />}</svg>
        <strong>{file ? file.name : label}</strong>
        <span className="muted text-sm">{file ? (pending ? `${file.kb.toLocaleString("de-DE")} KB · wird gelesen …` : `${file.kb.toLocaleString("de-DE")} KB · andere Datei wählen: hier klicken`) : hint}</span>
      </label>
      <button type="submit" className="btn btn-primary" disabled={!file || pending} aria-busy={pending} title={file ? undefined : "Bitte zuerst eine Datei wählen"}>{pending ? busy : submit}</button>
    </div>
  );
}
