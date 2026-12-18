"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Leaf, Zap, Settings2, Table2, BarChart3 } from "lucide-react";
import type { EnergyReport } from "@/types";
import { cn } from "@/lib/utils";

// Colors: the validated categorical slots for a dark surface, in order
// (local model, cloud, app), and a one-hue blue ramp for the heatmap.
const SOURCES = [
  { key: "local_model", label: "Local model", color: "#338ced" },
  { key: "cloud_model", label: "Cloud models", color: "#e76624" },
  { key: "app", label: "App (CPU)", color: "#00a888" },
] as const;
type SourceKey = (typeof SOURCES)[number]["key"];
const RAMP = ["#0f4a96", "#1757ac", "#1b64be", "#2370cd", "#257de0", "#338ced", "#519ced", "#6aabf1", "#84b9f3"];
const SURFACE = "#171C27";

const ACTIVITY_LABELS: Record<string, string> = {
  agent: "Agent answers",
  chat: "Chat answers (RAG)",
  documents: "Documents (summaries, embeddings)",
  images: "Image descriptions",
  daily: "Daily extract",
  follow_ups: "Follow-up questions",
  app: "App (search, embeddings, server)",
  other: "Other",
};

type Unit = "energy" | "co2";
const RANGES = [7, 30, 90, 365] as const;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function formatEnergy(wh: number): string {
  if (wh >= 1000) return `${(wh / 1000).toFixed(wh >= 10_000 ? 1 : 2)} kWh`;
  if (wh >= 10) return `${wh.toFixed(0)} Wh`;
  if (wh >= 0.1) return `${wh.toFixed(2)} Wh`;
  if (wh > 0) return `${(wh * 1000).toFixed(wh * 1000 >= 10 ? 0 : 1)} mWh`;
  return "0 Wh";
}

function formatCo2(g: number): string {
  if (g >= 1000) return `${(g / 1000).toFixed(g >= 10_000 ? 1 : 2)} kg`;
  if (g >= 10) return `${g.toFixed(0)} g`;
  if (g > 0) return `${g.toFixed(g >= 1 ? 1 : 2)} g`;
  return "0 g";
}

function formatDay(day: string, long = false): string {
  const d = new Date(`${day}T12:00:00`);
  return d.toLocaleDateString(undefined, long ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" });
}

/** A "nice" axis maximum and its step, for 4 gridlines. */
function niceScale(max: number): { top: number; step: number } {
  if (!(max > 0)) return { top: 1, step: 0.25 };
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  return { top: step * 4, step };
}

function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.floor(entry.contentRect.width))));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex items-center rounded-full border border-ink-600 p-0.5">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-full px-2.5 py-0.5 text-xs transition-colors",
            o.value === value ? "bg-ink-600 text-paper-100" : "text-paper-400 hover:text-paper-200"
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Tile({ label, value, detail, icon }: { label: string; value: string; detail?: string; icon?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-ink-600 bg-ink-800 px-5 py-4">
      <p className="flex items-center gap-1.5 text-xs text-paper-400">{icon}{label}</p>
      <p className="font-serif text-3xl mt-1.5 text-paper-100">{value}</p>
      {detail && <p className="text-xs text-paper-400 mt-1">{detail}</p>}
    </div>
  );
}

/** Daily energy (or CO2) stacked by source, with a crosshair and tooltip. */
function DailyChart({
  report,
  unit,
  hidden,
}: {
  report: EnergyReport;
  unit: Unit;
  hidden: Set<SourceKey>;
}) {
  const [boxRef, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const factor = unit === "co2" ? report.assumptions.gridGramsPerKwh / 1000 : 1;
  const format = unit === "co2" ? formatCo2 : formatEnergy;
  const shown = SOURCES.filter((s) => !hidden.has(s.key));
  const days = report.daily;

  const height = 220;
  const pad = { top: 12, right: 12, bottom: 26, left: 58 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const totals = days.map((d) => shown.reduce((n, s) => n + d[s.key] * factor, 0));
  const { top, step } = niceScale(Math.max(...totals, 0));
  const x = (i: number) => pad.left + (days.length <= 1 ? innerW / 2 : (i / (days.length - 1)) * innerW);
  const y = (v: number) => pad.top + innerH - (v / top) * innerH;

  // Bottom to top in slot order; each band from the running total.
  const bands = useMemo(() => {
    const base = days.map(() => 0);
    return shown.map((s) => {
      const lower = [...base];
      days.forEach((d, i) => { base[i] += d[s.key] * factor; });
      const upper = [...base];
      const topLine = upper.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
      const bottomLine = lower.map((v, i) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`).reverse().join("");
      return { source: s, path: `${topLine}${bottomLine}Z`, topLine, upper };
    });
    // x and y change with width and scale, which `shown`/`factor`/`top` cover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, shown.map((s) => s.key).join(","), factor, top, width]);

  const labelEvery = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor(innerW / 70))));

  function pick(clientX: number) {
    const rect = boxRef.current?.getBoundingClientRect();
    if (!rect || days.length === 0) return;
    const rel = clientX - rect.left - pad.left;
    const i = days.length <= 1 ? 0 : Math.round((rel / innerW) * (days.length - 1));
    setHover(Math.min(days.length - 1, Math.max(0, i)));
  }

  const active = hover !== null ? days[hover] : null;
  const tooltipLeft = hover !== null ? Math.min(Math.max(x(hover) + 12, 0), width - 190) : 0;

  return (
    <div ref={boxRef} className="relative select-none">
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`${unit === "co2" ? "CO2" : "Energy"} per day, stacked by source. Use the arrow keys to read each day.`}
        tabIndex={0}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerLeave={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") setHover((h) => Math.min(days.length - 1, (h ?? -1) + 1));
          else if (e.key === "ArrowLeft") setHover((h) => Math.max(0, (h ?? days.length) - 1));
          else if (e.key === "Escape") setHover(null);
        }}
        onBlur={() => setHover(null)}
        className="block outline-none focus-visible:ring-1 focus-visible:ring-brass-400/60 rounded"
      >
        {Array.from({ length: 5 }, (_, k) => k * step).map((v) => (
          <g key={v}>
            <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} stroke="#2A3140" strokeWidth={1} />
            <text x={pad.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="fill-paper-400 text-[10px] font-mono">
              {format(v)}
            </text>
          </g>
        ))}
        {bands.map((b) => (
          <g key={b.source.key}>
            <path d={b.path} fill={b.source.color} fillOpacity={0.82} style={{ transition: "d 300ms ease" }} />
            {/* A thin surface line between stacked bands. */}
            <path d={b.topLine} fill="none" stroke={SURFACE} strokeWidth={1.5} style={{ transition: "d 300ms ease" }} />
          </g>
        ))}
        {days.map((d, i) =>
          i % labelEvery === 0 || i === days.length - 1 ? (
            <text key={d.day} x={x(i)} y={height - 8} textAnchor="middle" className="fill-paper-400 text-[10px]">
              {formatDay(d.day)}
            </text>
          ) : null
        )}
        {hover !== null && (
          <g pointerEvents="none">
            <line x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + innerH} stroke="#8B92A3" strokeWidth={1} strokeDasharray="3 3" />
            {bands.map((b) => (
              <circle key={b.source.key} cx={x(hover)} cy={y(b.upper[hover])} r={4} fill={b.source.color} stroke={SURFACE} strokeWidth={2} />
            ))}
          </g>
        )}
      </svg>
      {active && hover !== null && (
        <div
          className="pointer-events-none absolute top-2 z-10 w-[180px] rounded-md border border-ink-500 bg-ink-900/95 px-3 py-2 text-xs shadow-card"
          style={{ left: tooltipLeft }}
        >
          <p className="text-paper-200 mb-1">{formatDay(active.day, true)}</p>
          {[...shown].reverse().map((s) => (
            <p key={s.key} className="flex items-center justify-between gap-2 text-paper-300">
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
                {s.label}
              </span>
              <span className="font-mono">{format(active[s.key] * factor)}</span>
            </p>
          ))}
          <p className="mt-1 flex justify-between border-t border-ink-600 pt-1 text-paper-200">
            <span>Total</span>
            <span className="font-mono">{format(totals[hover])}</span>
          </p>
        </div>
      )}
    </div>
  );
}

/** Energy by activity: one hue, largest first, with a hover breakdown by source. */
function ActivityBars({ report, unit }: { report: EnergyReport; unit: Unit }) {
  const [hover, setHover] = useState<string | null>(null);
  const factor = unit === "co2" ? report.assumptions.gridGramsPerKwh / 1000 : 1;
  const format = unit === "co2" ? formatCo2 : formatEnergy;
  const rows = report.activities.filter((a) => a.wh > 0);
  const max = Math.max(...rows.map((r) => r.wh), 0);
  if (!rows.length) return <p className="text-xs text-paper-400 py-6 text-center">Nothing measured in this range yet.</p>;
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((r) => {
        const share = report.totalWh > 0 ? (r.wh / report.totalWh) * 100 : 0;
        return (
          <li
            key={r.activity}
            className="relative"
            onPointerEnter={() => setHover(r.activity)}
            onPointerLeave={() => setHover(null)}
            onFocus={() => setHover(r.activity)}
            onBlur={() => setHover(null)}
            tabIndex={0}
          >
            <div className="flex items-baseline justify-between gap-2 mb-1 text-xs">
              <span className="text-paper-200 truncate">{ACTIVITY_LABELS[r.activity] ?? r.activity}</span>
              <span className="font-mono text-paper-400 shrink-0">
                {format(r.wh * factor)} · {share.toFixed(share >= 10 ? 0 : 1)}%
              </span>
            </div>
            <div className="h-2 rounded-full bg-ink-700 overflow-hidden">
              <div
                className="h-full rounded-full transition-[width] duration-500"
                style={{ width: `${Math.max(1.5, (r.wh / max) * 100)}%`, background: SOURCES[0].color }}
              />
            </div>
            {hover === r.activity && (
              <div className="absolute right-0 top-full z-10 mt-1 w-[200px] rounded-md border border-ink-500 bg-ink-900/95 px-3 py-2 text-xs shadow-card">
                {SOURCES.filter((s) => r.bySource[s.key]).map((s) => (
                  <p key={s.key} className="flex items-center justify-between gap-2 text-paper-300">
                    <span className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
                      {s.label}
                    </span>
                    <span className="font-mono">{format(r.bySource[s.key] * factor)}</span>
                  </p>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** When the energy is used: day of the week by hour, one-hue ramp. */
function Heatmap({ report, unit }: { report: EnergyReport; unit: Unit }) {
  const [hover, setHover] = useState<{ d: number; h: number } | null>(null);
  const factor = unit === "co2" ? report.assumptions.gridGramsPerKwh / 1000 : 1;
  const format = unit === "co2" ? formatCo2 : formatEnergy;
  const max = Math.max(...report.heatmap.flat(), 0);
  const color = (v: number) => {
    if (!(v > 0) || !(max > 0)) return "#1F2531";
    const t = Math.sqrt(v / max); // square root: small hours stay visible next to a busy one
    return RAMP[Math.min(RAMP.length - 1, Math.floor(t * (RAMP.length - 1) + 0.0001))];
  };
  return (
    <div className="relative">
      <div className="grid gap-[2px]" style={{ gridTemplateColumns: "32px repeat(24, minmax(0, 1fr))" }}>
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="text-center text-[9px] text-paper-400">{h % 3 === 0 ? h : ""}</span>
        ))}
        {report.heatmap.map((row, d) => (
          <div key={d} className="contents">
            <span className="text-[10px] text-paper-400 self-center">{DAYS[d]}</span>
            {row.map((v, h) => (
              <button
                key={h}
                type="button"
                aria-label={`${DAYS[d]} ${h}:00, ${format(v * factor)}`}
                onPointerEnter={() => setHover({ d, h })}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover({ d, h })}
                onBlur={() => setHover(null)}
                className={cn("aspect-square rounded-[3px] transition-colors", hover?.d === d && hover?.h === h && "ring-1 ring-paper-200")}
                style={{ background: color(v) }}
              />
            ))}
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center justify-between text-[10px] text-paper-400">
        <span>
          {hover
            ? `${DAYS[hover.d]} ${String(hover.h).padStart(2, "0")}:00–${String(hover.h + 1).padStart(2, "0")}:00 · ${format(report.heatmap[hover.d][hover.h] * factor)}`
            : `Hours in ${report.timeZone}`}
        </span>
        <span className="flex items-center gap-1">
          less
          {RAMP.filter((_, i) => i % 2 === 0).map((c) => <span key={c} className="h-2 w-3 rounded-sm" style={{ background: c }} />)}
          more
        </span>
      </div>
    </div>
  );
}

function AssumptionsForm({
  report,
  onSaved,
}: {
  report: EnergyReport;
  onSaved: () => void;
}) {
  const [values, setValues] = useState(report.assumptions);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fields: { key: keyof EnergyReport["assumptions"]; label: string; unit: string; hint: string; step: number }[] = [
    { key: "localModelWatts", label: "Local model", unit: "W", hint: "Extra power while the model answers. A wall power meter gives the real figure.", step: 1 },
    { key: "cpuWatts", label: "CPU at full load", unit: "W", hint: "The app's share is its CPU time spread over all cores.", step: 1 },
    { key: "cloudWhPer1kTokens", label: "Cloud model", unit: "Wh / 1k tokens", hint: "Prompt and reply tokens. Published figures for hosted models suggest 0.05–0.5.", step: 0.01 },
    { key: "gridGramsPerKwh", label: "Grid", unit: "g CO₂e / kWh", hint: "Your electricity's carbon intensity (about 250 for Italy's average).", step: 1 },
  ];
  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/energy", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values) });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="rounded-lg border border-ink-600 bg-ink-800 px-5 py-4">
      <p className="text-sm text-paper-200">Assumptions</p>
      <p className="text-xs text-paper-400 mt-0.5">
        The app measures busy time, CPU time and tokens; these turn them into energy and CO₂. Changing them recalculates the whole history.
      </p>
      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
        {fields.map((f) => (
          <label key={f.key} className="text-xs text-paper-300">
            <span className="flex items-baseline justify-between gap-2">
              {f.label}
              <span className="text-paper-400">{f.unit}</span>
            </span>
            <input
              type="number"
              min={0}
              step={f.step}
              value={values[f.key]}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: Number(e.target.value) }))}
              className="mt-1 w-full rounded-md border border-ink-600 bg-ink-900 px-2 py-1 font-mono text-paper-200 outline-none focus:border-brass-400/60"
            />
            <span className="mt-0.5 block text-[11px] text-paper-400">{f.hint}</span>
          </label>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="rounded-md bg-brass-400 px-3 py-1 text-xs font-medium text-ink-950 hover:bg-brass-300 disabled:opacity-50 transition-colors"
        >
          {saving ? "Saving…" : "Save and recalculate"}
        </button>
        {error && <span className="text-xs text-rust-400">{error}</span>}
      </div>
    </div>
  );
}

function DataTable({ report, unit }: { report: EnergyReport; unit: Unit }) {
  const factor = unit === "co2" ? report.assumptions.gridGramsPerKwh / 1000 : 1;
  const format = unit === "co2" ? formatCo2 : formatEnergy;
  const rows = [...report.daily].reverse().filter((d) => d.local_model + d.cloud_model + d.app > 0);
  if (!rows.length) return <p className="text-xs text-paper-400 py-4 text-center">No days with measurements in this range.</p>;
  return (
    <div className="max-h-72 overflow-y-auto">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-ink-800 text-paper-400">
          <tr>
            <th className="text-left font-normal py-1.5">Day</th>
            {SOURCES.map((s) => <th key={s.key} className="text-right font-normal py-1.5">{s.label}</th>)}
            <th className="text-right font-normal py-1.5">Total</th>
          </tr>
        </thead>
        <tbody className="font-mono text-paper-300">
          {rows.map((d) => (
            <tr key={d.day} className="border-t border-ink-700">
              <td className="py-1 font-sans">{formatDay(d.day, true)}</td>
              {SOURCES.map((s) => <td key={s.key} className="py-1 text-right">{format(d[s.key] * factor)}</td>)}
              <td className="py-1 text-right text-paper-200">{format((d.local_model + d.cloud_model + d.app) * factor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The Ledger's energy section: what the app and the agent use in
 * electricity and CO₂, measured by lib/energy and estimated with the
 * assumptions shown under "Assumptions".
 */
export function EnergyProfile() {
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const [unit, setUnit] = useState<Unit>("energy");
  const [hidden, setHidden] = useState<Set<SourceKey>>(new Set());
  const [view, setView] = useState<"chart" | "table">("chart");
  const [editing, setEditing] = useState(false);
  const [report, setReport] = useState<EnergyReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    fetch(`/api/energy?days=${days}`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error ?? `HTTP ${res.status}`);
        setReport(json as EnergyReport);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Couldn't load the energy profile."));
  }, [days]);

  useEffect(() => { load(); }, [load]);

  if (error && !report) return <p className="text-xs text-rust-400">{error}</p>;
  if (!report) return <div className="h-64 rounded-lg border border-ink-600 bg-ink-800 animate-pulse" aria-busy="true" aria-label="Loading the energy profile" />;

  const a = report.assumptions;
  const co2 = (wh: number) => (wh / 1000) * a.gridGramsPerKwh;
  const localShare = report.totalWh > 0 ? (report.bySource.local_model / report.totalWh) * 100 : 0;
  const perAgent = report.perAnswer.agent.wh;
  const perChat = report.perAnswer.chat.wh;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 flex-wrap">
        <Segmented
          label="Range"
          value={days}
          options={RANGES.map((d) => ({ value: d, label: d === 365 ? "1 year" : `${d} days` }))}
          onChange={setDays}
        />
        <Segmented
          label="Measure"
          value={unit}
          options={[{ value: "energy" as Unit, label: "Energy" }, { value: "co2" as Unit, label: "CO₂" }]}
          onChange={setUnit}
        />
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => setView((v) => (v === "chart" ? "table" : "chart"))}
          className="flex items-center gap-1 rounded-full border border-ink-600 px-2.5 py-0.5 text-xs text-paper-400 hover:text-paper-200 transition-colors"
        >
          {view === "chart" ? <Table2 size={12} /> : <BarChart3 size={12} />}
          {view === "chart" ? "Table" : "Chart"}
        </button>
        <button
          type="button"
          onClick={() => setEditing((e) => !e)}
          aria-expanded={editing}
          className="flex items-center gap-1 rounded-full border border-ink-600 px-2.5 py-0.5 text-xs text-paper-400 hover:text-paper-200 transition-colors"
        >
          <Settings2 size={12} />
          Assumptions
        </button>
      </div>

      {editing && <AssumptionsForm report={report} onSaved={() => { setEditing(false); load(); }} />}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Tile
          icon={<Zap size={12} />}
          label="Electricity"
          value={formatEnergy(report.totalWh)}
          detail={`last ${days === 365 ? "year" : `${days} days`}`}
        />
        <Tile
          icon={<Leaf size={12} />}
          label="CO₂ equivalent"
          value={formatCo2(co2(report.totalWh))}
          detail={`at ${a.gridGramsPerKwh} g/kWh`}
        />
        <Tile
          label="Per agent answer"
          value={perAgent !== null ? (unit === "co2" ? formatCo2(co2(perAgent)) : formatEnergy(perAgent)) : "—"}
          detail={`${report.perAnswer.agent.answers} answers${perChat !== null ? ` · chat: ${unit === "co2" ? formatCo2(co2(perChat)) : formatEnergy(perChat)}` : ""}`}
        />
        <Tile
          label="On this computer"
          value={`${localShare.toFixed(0)}%`}
          detail="local model and app; the rest is cloud"
        />
      </div>

      <div className="rounded-lg border border-ink-600 bg-ink-800 px-5 py-4">
        <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
          <p className="text-sm text-paper-200">{unit === "co2" ? "CO₂ per day" : "Electricity per day"}</p>
          <div className="flex items-center gap-3 flex-wrap" role="group" aria-label="Sources">
            {SOURCES.map((s) => {
              const off = hidden.has(s.key);
              return (
                <button
                  key={s.key}
                  type="button"
                  aria-pressed={!off}
                  onClick={() => setHidden((prev) => {
                    const next = new Set(prev);
                    if (next.has(s.key)) next.delete(s.key);
                    else next.add(s.key);
                    return next;
                  })}
                  className={cn("flex items-center gap-1.5 text-xs transition-opacity", off ? "opacity-40" : "text-paper-300")}
                  title={off ? `Show ${s.label}` : `Hide ${s.label}`}
                >
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
                  <span className="text-paper-300">{s.label}</span>
                  <span className="font-mono text-paper-400">
                    {unit === "co2" ? formatCo2(co2(report.bySource[s.key])) : formatEnergy(report.bySource[s.key])}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        {view === "chart" ? <DailyChart report={report} unit={unit} hidden={hidden} /> : <DataTable report={report} unit={unit} />}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="rounded-lg border border-ink-600 bg-ink-800 px-5 py-4">
          <p className="text-sm text-paper-200 mb-3">By activity</p>
          <ActivityBars report={report} unit={unit} />
        </div>
        <div className="rounded-lg border border-ink-600 bg-ink-800 px-5 py-4">
          <p className="text-sm text-paper-200 mb-3">When</p>
          <Heatmap report={report} unit={unit} />
        </div>
      </div>

      <p className="text-[11px] text-paper-400 leading-relaxed">
        Estimates: the app measures how long the local model server is busy, its own CPU time and the tokens cloud models
        process, and multiplies by the assumptions above. Idle power isn&apos;t counted, nor the local image model.
        {report.measuringSince
          ? ` Measuring since ${new Date(report.measuringSince).toLocaleDateString()}.`
          : " Nothing measured yet: ask a question to start."}
      </p>
    </div>
  );
}
