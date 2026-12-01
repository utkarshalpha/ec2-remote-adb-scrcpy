import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Toast } from "../lib/store";
import { Icon } from "./Icon";

// ------------------------------------------------------------ log drawer --
export function LogDrawer({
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
  const last = lines[lines.length - 1] ?? "No commands yet";

  return (
    <section className={`log-drawer glass${open ? " is-open" : ""}`} aria-label="Command log">
      <header>
        <button className="log-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="terminal" size={16} />
          <span className="log-title">Command log</span>
          <span className="count">{lines.length}</span>
          {!open && <span className="log-last">{last}</span>}
          <span className={`chev${open ? " is-open" : ""}`}>
            <Icon name="up" size={14} />
          </span>
        </button>
        {open && (
          <span className="log-actions">
            <button className="icon-button" title="Copy the log" aria-label="Copy the log" onClick={copy}>
              <Icon name="copy" size={16} />
            </button>
            <button className="icon-button" title="Save the log…" aria-label="Save the log" onClick={save}>
              <Icon name="download" size={16} />
            </button>
            <button className="icon-button" title="Clear the log" aria-label="Clear the log" onClick={onClear}>
              <Icon name="trash" size={16} />
            </button>
          </span>
        )}
      </header>
      {open && (
        <pre
          ref={bodyRef}
          className="log"
          tabIndex={0}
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
const TOAST_ICON: Record<string, string> = { info: "info", warning: "warning", error: "error", success: "check" };

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss(id: number): void }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!toasts.length || paused) return;
    const newest = toasts[toasts.length - 1];
    const timer = window.setTimeout(() => onDismiss(newest.id), newest.level === "error" ? 12000 : 6000);
    return () => window.clearTimeout(timer);
  }, [toasts, onDismiss, paused]);
  return (
    <div
      className="toasts"
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast glass toast-${toast.level}`}>
          <span className="toast-icon">
            <Icon name={TOAST_ICON[toast.level] ?? "info"} size={16} />
          </span>
          <span className="toast-text">{toast.text}</span>
          <button className="icon-button small" aria-label="Dismiss" title="Dismiss" onClick={() => onDismiss(toast.id)}>
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- sheets --
/** A modal sheet: dims the page, keeps focus inside, Escape cancels. */
export function Sheet({
  labelledBy,
  role = "dialog",
  onCancel,
  children,
}: {
  labelledBy: string;
  role?: "dialog" | "alertdialog";
  onCancel(): void;
  children: ReactNode;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    return () => previous?.focus?.();
  }, []);
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key !== "Tab" || !sheetRef.current) return;
    const items = sheetRef.current.querySelectorAll<HTMLElement>(
      "button:not(:disabled), input:not(:disabled), select, textarea:not(:disabled), [tabindex='0']",
    );
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  return (
    <div className="scrim" onKeyDown={onKeyDown} onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <div ref={sheetRef} className="sheet glass" role={role} aria-modal="true" aria-labelledby={labelledBy}>
        {children}
      </div>
    </div>
  );
}

export function ConfirmSheet({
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
    <Sheet labelledBy="sheet-title" role="alertdialog" onCancel={onCancel}>
      <div className="sheet-icon danger">
        <Icon name="warning" size={22} />
      </div>
      <h2 id="sheet-title">{title}</h2>
      <p>{text}</p>
      <div className="sheet-buttons">
        <button ref={cancelRef} onClick={onCancel}>
          Cancel
        </button>
        <button className="destructive" onClick={onConfirm}>
          {action}
        </button>
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------- key import --
export function KeySheet({ onClose, onDone }: { onClose(): void; onDone(text: string): void }) {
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
    <Sheet labelledBy="key-title" onCancel={onClose}>
      <div className="sheet-icon">
        <Icon name="key" size={22} />
      </div>
      <h2 id="key-title">Add the cdm.convrse.ai SSH key</h2>
      <p>Choose the .pem file, or paste its contents. It is stored for your Windows account only.</p>
      <input type="file" accept=".pem,.key,text/plain" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
      <textarea
        rows={5}
        placeholder="-----BEGIN … PRIVATE KEY-----"
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={Boolean(file)}
        spellCheck={false}
        aria-label="Private key text"
      />
      {error && (
        <p className="inline-error" role="alert">
          <Icon name="error" size={14} /> {error}
        </p>
      )}
      <div className="sheet-buttons">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={submit} disabled={busy || (!file && !text.trim())}>
          Store key
        </button>
      </div>
    </Sheet>
  );
}

// -------------------------------------------------------------- popover --
/** A small floating panel anchored under its button; Escape or a click outside closes it. */
export function Popover({ open, onClose, children }: { open: boolean; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const anchor = ref.current?.parentElement;
      if (anchor && !anchor.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div ref={ref} className="popover glass" role="dialog">
      {children}
    </div>
  );
}
