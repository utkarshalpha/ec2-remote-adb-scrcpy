import { useEffect, useRef, useState } from "react";
import type { Download, Toast } from "../lib/store";
import { Icon } from "./Icon";

// -------------------------------------------------------------- console --
export function Console({
  lines,
  onClear,
  onToast,
}: {
  lines: string[];
  onClear(): void;
  onToast(level: string, text: string): void;
}) {
  const [open, setOpen] = useState(false);
  const bodyRef = useRef<HTMLPreElement>(null);
  const atBottom = useRef(true);

  useEffect(() => {
    const body = bodyRef.current;
    if (open && body && atBottom.current) body.scrollTop = body.scrollHeight;
  }, [lines, open]);

  const text = () => lines.join("\n");
  const copy = () =>
    navigator.clipboard?.writeText(text()).then(
      () => onToast("info", "Command log copied."),
      () => onToast("warning", "The browser did not allow copying."),
    );
  const save = () => {
    const blob = new Blob([text() + "\n"], { type: "text/plain" });
    const link = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    link.href = URL.createObjectURL(blob);
    link.download = `cdc-command-log-${stamp}.txt`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  return (
    <section className={`console${open ? " open" : ""}`} aria-label="Command log">
      <header>
        <button className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? "down" : "up"} size={14} /> Command log
          <span className="count">{lines.length}</span>
        </button>
        {open && (
          <span className="console-actions">
            <button className="small" onClick={copy}>Copy</button>
            <button className="small" onClick={save}>Save…</button>
            <button className="small" onClick={onClear}>Clear</button>
          </span>
        )}
      </header>
      {open && (
        <pre
          ref={bodyRef}
          className="log"
          onScroll={(event) => {
            const el = event.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
        >
          {lines.join("\n")}
        </pre>
      )}
    </section>
  );
}

// --------------------------------------------------------------- toasts --
export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss(id: number): void }) {
  useEffect(() => {
    if (!toasts.length) return;
    const newest = toasts[toasts.length - 1];
    const timer = window.setTimeout(() => onDismiss(newest.id), newest.level === "error" ? 9000 : 5000);
    return () => window.clearTimeout(timer);
  }, [toasts, onDismiss]);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.level}`}>
          <span>{toast.text}</span>
          <button className="icon" aria-label="Dismiss" onClick={() => onDismiss(toast.id)}>
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ downloads --
function sizeText(size?: number) {
  if (size == null) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

export function Downloads({ downloads }: { downloads: Download[] }) {
  if (!downloads.length) return null;
  return (
    <section className="card">
      <header className="card-head">
        <h2>Files from the device</h2>
      </header>
      <ul className="downloads">
        {downloads.map((file) => (
          <li key={file.id}>
            <a href={`/api/download/${encodeURIComponent(file.id)}/${encodeURIComponent(file.name)}`} download>
              <Icon name="download" size={14} /> {file.name}
            </a>
            <span className="note">{sizeText(file.size)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// --------------------------------------------------------------- dialog --
export function ConfirmDialog({
  title,
  text,
  action,
  onConfirm,
  onCancel,
}: {
  title: string;
  text: string;
  action: string;
  onConfirm(): void;
  onCancel(): void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div className="backdrop" onKeyDown={(event) => event.key === "Escape" && onCancel()}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dialog-title">
        <h2 id="dialog-title">{title}</h2>
        <p>{text}</p>
        <div className="dialog-buttons">
          <button ref={cancelRef} onClick={onCancel}>Cancel</button>
          <button className="danger" onClick={onConfirm}>{action}</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------- key import --
export function KeyDialog({ onClose, onDone }: { onClose(): void; onDone(text: string): void }) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError("");
    const form = new FormData();
    if (file) form.append("file", file);
    else form.append("text", text);
    try {
      const response = await fetch("/api/key", { method: "POST", body: form, credentials: "same-origin" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) {
        setError(body.error || body.detail || "The key was not accepted.");
      } else {
        onDone("SSH key stored for this account.");
      }
    } catch {
      setError("Could not reach the console.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="key-title">
        <h2 id="key-title">Add the cdm.convrse.ai SSH key</h2>
        <p className="note">Choose the .pem file, or paste its contents. It is stored for your Windows account only.</p>
        <input type="file" accept=".pem,.key,text/plain" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        <textarea
          rows={6}
          placeholder="-----BEGIN … PRIVATE KEY-----"
          value={text}
          onChange={(event) => setText(event.target.value)}
          disabled={Boolean(file)}
          spellCheck={false}
        />
        {error && <p className="note error">{error}</p>}
        <div className="dialog-buttons">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={submit} disabled={busy || (!file && !text.trim())}>
            Store key
          </button>
        </div>
      </div>
    </div>
  );
}
