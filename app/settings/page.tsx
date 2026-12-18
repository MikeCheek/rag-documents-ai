"use client";

import { NotificationSettings } from "@/components/settings/NotificationSettings";
import { VisionModelSettings } from "@/components/settings/VisionModelSettings";
import { SkeletonBar } from "@/components/Skeleton";
import { useEffect, useState } from "react";
import { Check, SlidersHorizontal, Bot, Brain, AlertTriangle, Database, Mic, Plug } from "lucide-react";
import type { AppSettings, QueryOptimizationMode, RerankMode } from "@/types";
import { AgentToolsManager } from "@/components/settings/AgentToolsManager";
import { ApiConnectionsManager } from "@/components/settings/ApiConnectionsManager";
import { AutomationEndpointsManager } from "@/components/settings/AutomationEndpointsManager";
import { McpServersManager } from "@/components/settings/McpServersManager";
import { WebSearchSettings } from "@/components/settings/WebSearchSettings";
import { MemoryManager } from "@/components/settings/MemoryManager";
import { ModelPicker } from "@/components/settings/ModelPicker";
import { LocalLlmSettings } from "@/components/settings/LocalLlmSettings";
import { DangerZone } from "@/components/settings/DangerZone";
import { DataManager } from "@/components/settings/DataManager";
import { VoiceSettings } from "@/components/settings/VoiceSettings";
import { cn } from "@/lib/utils";

const FOLLOW_UP_OPTIONS: { value: "on" | "off"; label: string; description: string }[] = [
  {
    value: "on",
    label: "On",
    description:
      "One short extra model call per answer, made after the answer is complete, so it never slows the answer down.",
  },
  { value: "off", label: "Off", description: "No suggestions, and no extra call." },
];

const QUERY_OPTIONS: { value: QueryOptimizationMode; label: string; description: string }[] = [
  {
    value: "off",
    label: "Off",
    description:
      "Search with your question exactly as typed. Zero processing, fastest, but literal — no rewriting, no resolving \"it\"/\"that\" against earlier messages.",
  },
  {
    value: "local",
    label: "Local (NLP)",
    description:
      "Strips filler words and reduces words to their root form (\"running\" → \"run\", \"reports\" → \"report\") using an offline model. No API call, no cost, a few milliseconds.",
  },
  {
    value: "llm",
    label: "LLM",
    description:
      "Rewrites the question with the configured model to resolve pronouns and earlier context. Uses one extra model call per turn.",
  },
];

const RERANK_OPTIONS: { value: RerankMode; label: string; description: string }[] = [
  {
    value: "cohere",
    label: "Cohere",
    description:
      "Neural reranking via Cohere's API for the best precision. Automatically falls back to local BM25 if no key is set or a call fails — never blocks an answer.",
  },
  {
    value: "local",
    label: "Local model",
    description:
      "A reranking model on this computer reads the question with each passage, so it understands paraphrase, not just shared words. No API, no key; downloads ~280 MB once. Slow on a CPU: about 6 seconds per question here, for a few points better ranking than BM25.",
  },
  {
    value: "bm25",
    label: "Local (BM25)",
    description:
      "Classic lexical-overlap ranking (the algorithm behind most search engines), computed locally against the retrieved passages. No API call, instant.",
  },
  {
    value: "off",
    label: "Off",
    description: "Skip reranking entirely and use plain vector-similarity order.",
  },
];

const TABS = [
  { key: "general", label: "General", icon: SlidersHorizontal },
  { key: "agent", label: "Agent", icon: Bot },
  { key: "integrations", label: "Integrations", icon: Plug },
  { key: "memory", label: "Memory", icon: Brain },
  { key: "voice", label: "Voice", icon: Mic },
  { key: "data", label: "Data", icon: Database },
  { key: "danger", label: "Danger zone", icon: AlertTriangle },
] as const;
type TabKey = (typeof TABS)[number]["key"];

export default function SettingsPage() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cohereConfigured, setCohereConfigured] = useState<boolean | null>(null);
  const [tab, setTab] = useState<TabKey>("general");
  // Bumped when API connections change, so the tools list (which shows
  // connection names) reloads.
  const [integrationsVersion, setIntegrationsVersion] = useState(0);

  function loadSettings() {
    fetch("/api/settings")
      .then((res) => res.json())
      .then((json) => setSettings(json.limits))
      .catch((err) => setError(err?.message ?? "Failed to load settings"));
  }

  useEffect(() => {
    loadSettings();

    fetch("/api/usage")
      .then((res) => res.json())
      .then((json) => setCohereConfigured(json?.configured?.cohere ?? null))
      .catch(() => {});
  }, []);

  async function update(patch: Partial<AppSettings>) {
    const key = Object.keys(patch)[0];
    setSavingKey(key);
    if (key !== "localLlm") setSettings((s) => (s ? { ...s, ...patch } : s));
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to update setting");
      setSettings(json.limits);
      setError(null);
      return true;
    } catch (err: any) {
      setError(err?.message ?? "Failed to update setting");
      return false;
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <main className="h-full overflow-y-auto bg-ink-900 text-paper-200">
      <div className="max-w-[820px] mx-auto px-6 py-8">
        <h1 className="font-serif italic text-3xl text-paper-100">The Method</h1>
        <p className="text-sm text-paper-400 mt-1 mb-6">
          How each question gets processed before it&apos;s answered — trade API calls
          for retrieval quality wherever you like.
        </p>

        <div className="flex items-center gap-1 border-b border-ink-600 mb-8 overflow-x-auto">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={cn(
                  "flex items-center gap-1.5 text-sm px-3.5 py-2.5 border-b-2 -mb-px whitespace-nowrap transition-colors",
                  active
                    ? t.key === "danger"
                      ? "border-rust-500 text-rust-400"
                      : "border-brass-400 text-brass-300"
                    : "border-transparent text-paper-400 hover:text-paper-200"
                )}
              >
                <Icon size={14} />
                {t.label}
              </button>
            );
          })}
        </div>

        {error && (
          <p className="text-sm text-rust-400 border border-rust-500/30 bg-rust-500/10 rounded-lg px-4 py-3 mb-6">
            {error}
          </p>
        )}

        {!settings ? (
          <div className="flex flex-col gap-6 max-w-2xl animate-pulse" aria-busy="true" aria-label="Loading settings">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex flex-col gap-2.5">
                <SkeletonBar className="h-4 w-40" />
                <SkeletonBar className="h-3 w-full" />
                <SkeletonBar className="h-9 w-full rounded-lg" />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-10">
            {tab === "general" && (
              <>
                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Model</h2>
                  <LocalLlmSettings
                    value={settings.localLlm}
                    saving={savingKey !== null}
                    onSave={(value) => update({ localLlm: value })}
                  />
                  {!settings.localLlm && (
                    <>
                      <p className="text-xs text-paper-400 mb-3 leading-relaxed">
                        Use the free auto-router or enter a custom OpenRouter model ID for Claude, GPT, or another model.
                      </p>
                      <ModelPicker
                        value={settings.openrouterModel}
                        onSave={(model) => update({ openrouterModel: model })}
                      />
                    </>
                  )}
                </section>

                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Query optimization</h2>
                  <p className="text-xs text-paper-400 mb-3 leading-relaxed">
                    Runs before retrieval, turning your question into a better search query.
                  </p>
                  <ModeGroup
                    options={QUERY_OPTIONS}
                    value={settings.queryOptimization}
                    onChange={(value) => update({ queryOptimization: value })}
                    saving={savingKey === "queryOptimization"}
                  />
                </section>

                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Reranking</h2>
                  <p className="text-xs text-paper-400 mb-3 leading-relaxed">
                    Runs after retrieval, reordering the candidate passages by relevance
                    before they're sent to the model.
                  </p>
                  <ModeGroup
                    options={RERANK_OPTIONS}
                    value={settings.rerankMethod}
                    onChange={(value) => update({ rerankMethod: value })}
                    saving={savingKey === "rerankMethod"}
                    note={
                      cohereConfigured === false
                        ? 'No COHERE_API_KEY is set — "Cohere" will behave the same as "Local (BM25)" until you add one.'
                        : undefined
                    }
                  />
                </section>

                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Follow-up questions</h2>
                  <p className="text-xs text-paper-400 mb-3 leading-relaxed">
                    After each answer, suggest three questions you might ask next, as buttons under the
                    latest answer.
                  </p>
                  <ModeGroup
                    options={FOLLOW_UP_OPTIONS}
                    value={settings.followUps ? "on" : "off"}
                    onChange={(value) => update({ followUps: value === "on" })}
                    saving={savingKey === "followUps"}
                  />
                </section>

                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Images</h2>
                  <p className="text-xs text-paper-400 mb-3 leading-relaxed">
                    Images you add to the Shelf or attach to a question are described by this vision model
                    on OpenRouter, even when answers come from a local model: one extra call per image.
                    Text in Shelf images is also read with OCR, offline.
                  </p>
                  <VisionModelSettings
                    value={settings.visionModel}
                    saving={savingKey === "visionModel"}
                    onSave={(model) => update({ visionModel: model })}
                  />
                </section>

                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Notifications</h2>
                  <p className="text-xs text-paper-400 mb-3 leading-relaxed">
                    Notifications on your phone, even with the app closed. Turn them on from each device that
                    should get them; the choices below apply to all of them.
                  </p>
                  <NotificationSettings
                    notifyDocuments={settings.notifyDocuments}
                    notifyDaily={settings.notifyDaily}
                    notifyHour={settings.notifyHour}
                    onSave={(patch) => update(patch)}
                  />
                </section>
              </>
            )}

            {tab === "agent" && (
              <>
                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Agent mode</h2>
                  <p className="text-xs text-paper-400 mb-3 leading-relaxed">
                    Switch a chat into Agent mode (top navbar) and the model can call
                    tools — possibly several times — before answering. The step
                    limit below caps the total number of tool calls in a single
                    turn, even if the model requests several at once — each one is
                    a real search or API call, not a free action.
                  </p>

                  <MaxStepsInput value={settings.agentMaxSteps} onSave={(v) => update({ agentMaxSteps: v })} />
                </section>

                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Web search</h2>
                  <WebSearchSettings
                    value={settings.searxngBaseUrl}
                    onSave={(url) => update({ searxngBaseUrl: url })}
                  />
                </section>

                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Tools</h2>
                  <p className="text-xs text-paper-400 leading-relaxed">
                    Custom tools, API connections and MCP servers are under{" "}
                    <button onClick={() => setTab("integrations")} className="text-brass-300 hover:underline">
                      Integrations
                    </button>
                    .
                  </p>
                </section>
              </>
            )}

            {tab === "integrations" && (
              <>
                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Automation endpoints</h2>
                  <p className="text-xs text-paper-400 mb-3">Create a URL and bearer token for scripts or tests. Select the app actions each endpoint can call.</p>
                  <AutomationEndpointsManager />
                </section>
                <section>
                  <h2 className="text-xs text-paper-400 mb-3">API connections</h2>
                  <ApiConnectionsManager onChanged={() => setIntegrationsVersion((v) => v + 1)} />
                </section>

                <section>
                  <h2 className="text-xs text-paper-400 mb-3">Tools</h2>
                  <AgentToolsManager refreshKey={integrationsVersion} />
                </section>

                <section>
                  <h2 className="text-xs text-paper-400 mb-3">MCP servers</h2>
                  <McpServersManager />
                </section>

                <p className="text-[11px] text-paper-400 leading-relaxed">
                  Everything here is only used in Agent mode, and only when the model decides to call it. Tool results
                  come from outside your documents, so treat them as untrusted: a malicious page or API response can try
                  to steer the model.
                </p>
              </>
            )}

            {tab === "memory" && (
              <section>
                <h2 className="text-xs text-paper-400 mb-3">Memory</h2>
                <p className="text-xs text-paper-400 mb-3 leading-relaxed">
                  Facts and standing instructions Agent mode has saved — carries
                  across every chat, not just the one it was saved from. The
                  current list is given to the model at the start of every
                  Agent-mode turn; it calls <span className="font-mono">remember</span>{" "}
                  when you ask it to remember something, and{" "}
                  <span className="font-mono">forget</span> when you ask it to
                  forget something. You can also add or remove entries directly
                  here.
                </p>
                <MemoryManager />
              </section>
            )}

            {tab === "voice" && (
              <section>
                <h2 className="text-xs text-paper-400 mb-3">Voice</h2>
                <VoiceSettings
                  whisperModel={settings.whisperModel}
                  onSaveWhisperModel={(model) => update({ whisperModel: model })}
                  saving={savingKey === "whisperModel"}
                />
              </section>
            )}

            {tab === "data" && (
              <section>
                <h2 className="text-xs text-paper-400 mb-3">Data</h2>
                <p className="text-xs text-paper-400 mb-3 leading-relaxed">
                  Back up or move everything you've built here — documents,
                  chats, memory, and custom tools.
                </p>
                <DataManager />
              </section>
            )}

            {tab === "danger" && (
              <section>
                <h2 className="text-xs text-rust-400 mb-3">Danger zone</h2>
                <DangerZone onDone={loadSettings} />
              </section>
            )}
          </div>
        )}
      </div>
    </main>
  );
}

function MaxStepsInput({ value, onSave }: { value: number; onSave: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => setDraft(String(value)), [value]);

  function commit() {
    const n = Math.round(Number(draft));
    if (Number.isFinite(n) && n >= 1 && n <= 20 && n !== value) {
      onSave(n);
    } else {
      setDraft(String(value));
    }
  }

  return (
    <label className="flex items-center justify-between gap-3 rounded-lg border border-ink-600 bg-ink-800 px-4 py-3 max-w-xs">
      <span className="text-sm text-paper-300">Max tool-call steps per turn</span>
      <input
        type="number"
        min={1}
        max={20}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
            e.currentTarget.blur();
          }
        }}
        className="w-16 bg-ink-700 border border-ink-600 rounded px-2 py-1 text-paper-200 text-right outline-none focus:border-brass-400/60"
      />
    </label>
  );
}

function ModeGroup<T extends string>({
  options,
  value,
  onChange,
  saving,
  note,
}: {
  options: { value: T; label: string; description: string }[];
  value: T;
  onChange: (value: T) => void;
  saving?: boolean;
  note?: string;
}) {
  return (
    <div>
      <div className="flex flex-col gap-2">
        {options.map((opt) => (
          <button
            key={opt.value}
            onClick={() => onChange(opt.value)}
            disabled={saving}
            className={cn(
              "text-left rounded-lg border px-4 py-3 transition-colors disabled:opacity-60",
              value === opt.value
                ? "border-brass-400/60 bg-brass-400/5"
                : "border-ink-600 hover:border-ink-500 bg-ink-800"
            )}
          >
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "flex items-center justify-center h-4 w-4 rounded-full border shrink-0",
                  value === opt.value ? "border-brass-400 bg-brass-400" : "border-ink-600"
                )}
              >
                {value === opt.value && <Check size={10} className="text-ink-950" strokeWidth={3} />}
              </span>
              <span className="text-sm text-paper-200 font-medium">{opt.label}</span>
            </div>
            <p className="text-xs text-paper-400 mt-1 ml-6 leading-relaxed">
              {opt.description}
            </p>
          </button>
        ))}
      </div>
      {note && <p className="text-xs text-paper-400 mt-2">{note}</p>}
    </div>
  );
}
