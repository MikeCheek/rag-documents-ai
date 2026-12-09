"use client";

import { useState } from "react";
import { api, Field, GhostButton, PrimaryButton, Select, TextInput } from "@/components/settings/form";
import type { AppSettings } from "@/types";

export function LocalLlmSettings({
  value,
  saving,
  onSave,
}: {
  value: AppSettings["localLlm"];
  saving: boolean;
  onSave: (value: AppSettings["localLlm"]) => Promise<boolean>;
}) {
  const [useLocal, setUseLocal] = useState(Boolean(value));
  const [baseUrl, setBaseUrl] = useState(value?.baseUrl ?? "http://localhost:3500/v1");
  const [model, setModel] = useState(value?.model ?? "");
  const [saved, setSaved] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  async function testConnection() {
    setTesting(true);
    setTestResult(null);
    try {
      await api("/api/settings/local-llm/test", { method: "POST", json: { baseUrl, model } });
      setTestResult({ ok: true, message: "Connected. The model streamed a reply." });
    } catch (err) {
      setTestResult({ ok: false, message: (err as Error).message });
    } finally {
      setTesting(false);
    }
  }

  return (
    <form
      className="flex flex-col gap-3 mb-4"
      onChange={() => {
        setSaved(false);
        setTestResult(null);
      }}
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving || testing) return;
        setSaved(await onSave(useLocal ? { baseUrl, model } : null));
      }}
    >
      <Field label="LLM provider">
        <Select disabled={saving || testing} value={useLocal ? "local" : "openrouter"} onChange={(e) => setUseLocal(e.target.value === "local")}>
          <option value="openrouter">OpenRouter</option>
          <option value="local">Local (OpenAI-compatible)</option>
        </Select>
      </Field>
      {useLocal && (
        <>
          <Field label="API base URL" hint="If the app runs in Docker and the model runs on your host, use host.docker.internal in place of localhost.">
            <TextInput mono required disabled={saving || testing} type="url" maxLength={2048} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
          </Field>
          <Field label="Model ID" hint="Enter the exact ID configured on your LLM server. Agent mode requires tool calling.">
            <TextInput mono required disabled={saving || testing} maxLength={200} value={model} onChange={(e) => setModel(e.target.value)} />
          </Field>
        </>
      )}
      <div className="flex items-center gap-3">
        <PrimaryButton type="submit" disabled={saving || testing}>{saving ? "Saving…" : "Save provider"}</PrimaryButton>
        {useLocal && (
          <GhostButton type="button" disabled={saving || testing || !baseUrl.trim() || !model.trim()} onClick={testConnection}>
            {testing ? "Testing…" : "Test connection"}
          </GhostButton>
        )}
        <span role="status" className="text-xs text-paper-400">{saved ? "Provider saved" : ""}</span>
      </div>
      <p role="status" className={testResult?.ok ? "text-xs text-teal-400" : "text-xs text-rust-400"}>
        {testResult?.message}
      </p>
    </form>
  );
}
