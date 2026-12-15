import { useState } from "react";
import { USAGE_HISTORY } from "../lib/store";
import { USAGE_KEYS, type Tone, type UsageKey, type UsagePayload } from "../lib/protocol";
import { Spinner } from "./Icon";
import { StatusPill } from "./Panels";

const LABELS: Record<UsageKey, string> = {
  cpu: "CPU",
  gpu: "GPU",
  memory: "Memory",
  storage: "Storage",
  network: "Network",
};

function points(values: Array<number | null>, maximum: number, width: number, height: number): string[] {
  // One polyline per unbroken run: a missing reading leaves a gap, not a zero.
  const runs: string[] = [];
  let current: string[] = [];
  const step = width / (USAGE_HISTORY - 1);
  const offset = USAGE_HISTORY - values.length;
  values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) {
      if (current.length) runs.push(current.join(" "));
      current = [];
      return;
    }
    const x = (offset + index) * step;
    const y = height - Math.min(1, Math.max(0, value / (maximum || 1))) * height;
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  });
  if (current.length) runs.push(current.join(" "));
  return runs;
}

function Graph({
  metric,
  values,
  second,
  maximum,
}: {
  metric: UsageKey;
  values: Array<number | null>;
  second?: Array<number | null>;
  maximum: number;
}) {
  const width = 300;
  const height = 90;
  return (
    <svg className={`graph metric-${metric}`} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img"
      aria-label={`${LABELS[metric]}, last two minutes`}>
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} x1={0} x2={width} y1={height * f} y2={height * f} className="gridline" />
      ))}
      {points(values, maximum, width, height).map((run, i) => (
        <polyline key={`a${i}`} points={run} className="series" />
      ))}
      {second &&
        points(second, maximum, width, height).map((run, i) => (
          <polyline key={`b${i}`} points={run} className="series dashed" />
        ))}
    </svg>
  );
}

export function UsagePanel({
  latest,
  history,
  status,
}: {
  latest: UsagePayload | null;
  history: Record<UsageKey | "network_tx", Array<number | null>>;
  status: { text: string; tone: Tone };
}) {
  const [selected, setSelected] = useState<UsageKey>("cpu");
  const view = latest?.views[selected];
  const maximum = selected === "network" ? latest?.network_scale ?? 100_000 : view?.maximum ?? 100;
  const hasData = history[selected].some((value) => value !== null);

  return (
    <div className="stack">
      <div className="usage-status">
        <span className="secondary">Sampled every 2 s while this tab is open</span>
        <StatusPill text={status.text} tone={status.tone} />
      </div>
      <div className="usage">
        <ul className="usage-list" role="tablist" aria-label="Metric">
          {USAGE_KEYS.map((key) => (
            <li key={key} role="presentation">
              <button role="tab" aria-selected={selected === key} className={`metric-${key}`} onClick={() => setSelected(key)}>
                <span className="swatch" />
                <span className="usage-name">{LABELS[key]}</span>
                <span className="usage-row">{latest?.rows[key] ?? "…"}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="usage-detail">
          {view && (
            <>
              <div className="usage-head">
                <strong className="usage-big">{view.big}</strong>
                <span className="secondary">{view.subtitle}</span>
              </div>
              <div className="graph-caption">
                <span>{view.top_left}</span>
                <span>{view.top_right}</span>
              </div>
            </>
          )}
          {hasData ? (
            <Graph
              metric={selected}
              values={history[selected]}
              second={view?.two_series ? history.network_tx : undefined}
              maximum={maximum}
            />
          ) : (
            <div className="graph is-empty">
              {status.tone === "pending" && <Spinner size={14} />}
              <span>{view?.message || (status.tone === "idle" ? "Sampling is paused." : "Waiting for the first reading…")}</span>
            </div>
          )}
          {view?.capacity != null && (
            <div className={`capacity metric-${selected}`}>
              <div style={{ width: `${Math.round(view.capacity * 100)}%` }} />
            </div>
          )}
          {view && view.legend.length > 0 && (
            <ul className="legend">
              {view.legend.map(([text, role]) => (
                <li key={text} className={`legend-${role} metric-${selected}`}>
                  <span className="swatch" /> {text}
                </li>
              ))}
            </ul>
          )}
          {view?.cores && (
            <div className={`cores metric-${selected}`} aria-label="Per-core load">
              {view.cores.map((value, index) => (
                <div key={index} title={`Core ${index}: ${Math.round(value)}%`}>
                  <span style={{ height: `${Math.min(100, Math.max(0, value))}%` }} />
                </div>
              ))}
            </div>
          )}
          {view && (
            <dl className="stats">
              {view.stats.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
    </div>
  );
}
