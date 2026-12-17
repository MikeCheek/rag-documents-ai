"use client";

import { useEffect, useState, type FormEvent } from "react";

type Endpoint = { slug: string; operations: string[] };

export function AutomationEndpointsManager() {
  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [operations, setOperations] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [slug, setSlug] = useState("");
  const [fullAccess, setFullAccess] = useState(false);
  const [credential, setCredential] = useState<{ slug: string; token: string } | null>(null);
  const [busy, setBusy] = useState(true);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/automation-endpoints")
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? "Could not load endpoints.");
        setEndpoints(body.endpoints);
        setOperations(body.operations);
        setReady(true);
      })
      .catch(error => setError(error.message))
      .finally(() => setBusy(false));
  }, []);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/automation-endpoints", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fullAccess ? { slug, fullAccess: true } : { slug, operations: selected }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not create endpoint.");
      setEndpoints(current => [body.endpoint, ...current]);
      setCredential({ slug: body.endpoint.slug, token: body.token });
      setSlug("");
      setSelected([]);
      setFullAccess(false);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(name: string) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/automation-endpoints?slug=${encodeURIComponent(name)}`, { method: "DELETE" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? "Could not revoke endpoint.");
      setEndpoints(current => current.filter(entry => entry.slug !== name));
      setCredential(current => current?.slug === name ? null : current);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 text-xs text-paper-300">
      {error && <p role="alert" className="text-rust-300">{error}</p>}
      {busy && !ready && <p role="status">Loading endpoints…</p>}
      {credential && (
        <div className="space-y-2 rounded border border-brass-500/30 p-3">
          <label htmlFor="automation-token">Bearer token for {credential.slug}. Save it now. It appears once.</label>
          <input id="automation-token" readOnly value={credential.token} className="w-full rounded bg-black/20 px-2 py-1 font-mono" />
          <button type="button" className="text-brass-300 hover:underline" onClick={() => setCredential(null)}>Hide token</button>
        </div>
      )}
      {endpoints.map(endpoint => (
        <div key={endpoint.slug} className="flex items-start justify-between gap-3 rounded border border-paper-400/20 p-3">
          <details className="min-w-0">
            <summary className="break-all font-mono">
              /api/endpoints/{endpoint.slug}
              {endpoint.operations.includes("*") && <span className="ml-2 rounded bg-rust-500/20 px-1.5 py-0.5 font-sans text-rust-300">Full access · development only</span>}
            </summary>
            <ul className="mt-2 space-y-1">{endpoint.operations.includes("*")
              ? <li className="text-rust-300">Every operation, including ones added later and the danger zone.</li>
              : endpoint.operations.map(operation => <li key={operation} className="break-all font-mono">{operation}</li>)}</ul>
          </details>
          <button type="button" disabled={busy} className="text-rust-300 hover:underline disabled:opacity-50" onClick={() => revoke(endpoint.slug)}>Revoke</button>
        </div>
      ))}
      {ready && (
        <form onSubmit={create} className="space-y-3">
          <label className="block">
            Endpoint name
            <input required value={slug} onChange={event => setSlug(event.target.value)} placeholder="router-trial" maxLength={48} className="mt-1 block w-full rounded border border-paper-400/20 bg-black/20 px-2 py-1" />
          </label>
          <label className="flex items-start gap-2 rounded border border-rust-500/40 p-2">
            <input type="checkbox" checked={fullAccess} disabled={busy} onChange={event => setFullAccess(event.target.checked)} />
            <span>
              <span className="font-medium text-rust-300">Full access (development only)</span>
              <span className="mt-1 block text-paper-400">Allows every operation, including ones added later. Anyone with the token can read and change all chats and documents, change settings, and erase everything through the danger zone. Use it only for local development, never on a deployment others can reach, and revoke it when you're done.</span>
            </span>
          </label>
          <fieldset className="max-h-52 space-y-1 overflow-y-auto rounded border border-paper-400/20 p-2" disabled={busy || fullAccess} hidden={fullAccess}>
            <legend>Allowed operations</legend>
            {operations.map(operation => (
              <label key={operation} className="flex items-start gap-2 font-mono">
                <input type="checkbox" checked={selected.includes(operation)} onChange={event => {
                  const checked = event.target.checked;
                  setSelected(current => checked ? [...current, operation] : current.filter(value => value !== operation));
                }} />
                <span className="break-all">{operation}</span>
              </label>
            ))}
          </fieldset>
          <button type="submit" disabled={busy || !slug.trim() || (!fullAccess && !selected.length)} className="rounded border border-brass-500/50 px-3 py-1 text-brass-300 disabled:opacity-50">{fullAccess ? "Create full-access endpoint" : "Create endpoint"}</button>
        </form>
      )}
    </div>
  );
}
