// Is the local model answering? Shown in the top bar (components/
// BackgroundWork.tsx), so a frozen model doesn't go unnoticed while
// summaries and answers quietly wait on it.
//
// Read from Local AI Lab's status, which checks its model on its own (a
// 1-token request when quiet, restarting it if it froze, and saying so when
// the GPU driver itself has frozen). Other servers aren't checked here: a
// request that fails says what's wrong.

import { reachableUrl } from "./local-url";
import type { AppSettings } from "@/types";

export type LocalModelProblem = { message: string };

const TIMEOUT_MS = 8_000;
const CACHE_MS = 20_000;
let cached: { at: number; key: string; value: LocalModelProblem | null } | null = null;

/** A problem with the local model worth showing, or null if it's fine (or not a Lab). */
export async function localModelProblem(settings: Pick<AppSettings, "localLlm">): Promise<LocalModelProblem | null> {
  if (!settings.localLlm) return null;
  const root = reachableUrl(settings.localLlm.baseUrl).replace(/\/v1\/?$/, "");
  if (cached && cached.key === root && Date.now() - cached.at < CACHE_MS) return cached.value;
  const value = await check(root);
  cached = { at: Date.now(), key: root, value };
  return value;
}

/** The problem from a Lab status, or null. Exported for tests. */
export function problemFromStatus(status: any): LocalModelProblem | null {
  const llm = status?.llm;
  if (!llm || typeof llm.state !== "string") return null; // not a Lab
  if (llm.state === "error") return { message: String(llm.message || "The local model stopped. Start it again in Local AI Lab.") };
  if (llm.state === "starting" && /^Restarting/.test(String(llm.message ?? ""))) {
    return { message: `Local AI Lab is restarting the model: ${String(llm.message).replace(/^Restarting[^:]*:\s*/, "")}.` };
  }
  return null; // running, loading, or stopped (it starts on the next request)
}

async function check(root: string): Promise<LocalModelProblem | null> {
  let res: Response;
  try {
    res = await fetch(`${root}/api/status`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
      headers: process.env.LOCAL_LLM_API_KEY ? { Authorization: `Bearer ${process.env.LOCAL_LLM_API_KEY}` } : {},
    });
  } catch (err: any) {
    if (err?.name === "TimeoutError") {
      return { message: "Local AI Lab isn't answering. If the PC's GPU froze, press Win+Ctrl+Shift+B there, or restart the Lab." };
    }
    // Not reachable at all: the server is off, or it isn't a Lab. Requests will say which.
    return null;
  }
  if (!res.ok) return null; // no /api/status: not a Lab
  return problemFromStatus(await res.json().catch(() => null));
}
