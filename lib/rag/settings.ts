import { DEFAULT_VISION_MODEL } from "./vision-models";
import { eq } from "drizzle-orm";
import { getDb, settingsTable } from "@/db";
import type { AppLimits, AppSettings, QueryOptimizationMode, RerankMode } from "@/types";
import { DEFAULT_WHISPER_MODEL, WHISPER_MODEL_IDS } from "@/lib/voice/whisper-models";

export type { AppLimits, AppSettings, QueryOptimizationMode, RerankMode };
export { DEFAULT_WHISPER_MODEL, WHISPER_MODEL_OPTIONS } from "@/lib/voice/whisper-models";

export const DEFAULT_LIMITS: AppLimits = {
  cohereMonthlyCap: 1000,
  coherePerMinuteCap: 10,
  openrouterPerMinuteCap: 20,
  openrouterDailyCap: 50,
  agentMaxSteps: 6,
};

const QUERY_OPTIMIZATION_MODES: QueryOptimizationMode[] = ["off", "local", "llm"];
const RERANK_MODES: RerankMode[] = ["cohere", "local", "bm25", "off"];

export async function getSettings(): Promise<AppSettings> {
  const db = getDb();
  const [row] = await db.select().from(settingsTable).where(eq(settingsTable.id, 1));

  if (row) {
    return {
      cohereMonthlyCap: row.cohereMonthlyCap,
      coherePerMinuteCap: row.coherePerMinuteCap,
      openrouterPerMinuteCap: row.openrouterPerMinuteCap,
      openrouterDailyCap: row.openrouterDailyCap,
      agentMaxSteps: row.agentMaxSteps,
      openrouterModel: row.openrouterModel,
      localLlm: row.localLlm,
      localLlmSaved: row.localLlmSaved ?? row.localLlm ?? null,
      searxngBaseUrl: row.searxngBaseUrl,
      whisperModel: row.whisperModel,
      followUps: row.followUps,
      visionModel: row.visionModel,
      notifyDocuments: row.notifyDocuments,
      notifyDaily: row.notifyDaily,
      notifyHour: row.notifyHour,
      queryOptimization: row.queryOptimization as QueryOptimizationMode,
      rerankMethod: row.rerankMethod as RerankMode,
    };
  }

  // First read: create the singleton row. Default reranking to Cohere only
  // if a key is actually configured, otherwise start on the free local
  // option rather than a mode that would silently no-op every time. The
  // model seeds from OPENROUTER_MODEL if set, so an existing deployment's
  // env-configured model carries over — after this it's DB-controlled via
  // Settings, not the env var, which only matters for a first run.
  const seed: AppSettings = {
    ...DEFAULT_LIMITS,
    queryOptimization: "local",
    rerankMethod: process.env.COHERE_API_KEY ? "cohere" : "bm25",
    openrouterModel: process.env.OPENROUTER_MODEL || "openrouter/free",
    localLlm: null,
    searxngBaseUrl: process.env.SEARXNG_BASE_URL?.trim() || null,
    whisperModel: DEFAULT_WHISPER_MODEL,
    followUps: true,
    visionModel: DEFAULT_VISION_MODEL,
    notifyDocuments: true,
    notifyDaily: true,
    notifyHour: 8,
  };

  await db.insert(settingsTable).values({ id: 1, ...seed }).onConflictDoNothing();

  return seed;
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  if (patch.queryOptimization && !QUERY_OPTIMIZATION_MODES.includes(patch.queryOptimization)) {
    throw new Error(`Invalid queryOptimization: ${patch.queryOptimization}`);
  }
  if (patch.rerankMethod && !RERANK_MODES.includes(patch.rerankMethod)) {
    throw new Error(`Invalid rerankMethod: ${patch.rerankMethod}`);
  }
  if (patch.openrouterModel !== undefined) {
    const model = patch.openrouterModel.trim();
    if (!model || model.length > 200) {
      throw new Error("openrouterModel must be a non-empty model id (max 200 characters).");
    }
    patch.openrouterModel = model;
  }
  if (patch.searxngBaseUrl !== undefined) {
    const url = (patch.searxngBaseUrl ?? "").trim();
    if (!url) {
      patch.searxngBaseUrl = null; // clears it — web search stops being offered
    } else if (!/^https?:\/\//i.test(url)) {
      throw new Error("searxngBaseUrl must start with http:// or https://");
    } else {
      patch.searxngBaseUrl = url.replace(/\/+$/, ""); // no trailing slash
    }
  }

  if (patch.whisperModel !== undefined && !WHISPER_MODEL_IDS.includes(patch.whisperModel as any)) {
    throw new Error(`Invalid whisperModel: ${patch.whisperModel}`);
  }

  const db = getDb();
  const current = await getSettings();

  // Setting up a local model also remembers it for the switch in the chat;
  // switching to OpenRouter (null) keeps the one in use.
  if (patch.localLlm) patch.localLlmSaved = patch.localLlm;
  else if (patch.localLlm === null && (current.localLlm || current.localLlmSaved)) {
    patch.localLlmSaved = current.localLlm ?? current.localLlmSaved;
  }
  const next = { ...current, ...patch };

  const [row] = await db
    .insert(settingsTable)
    .values({ id: 1, ...next })
    .onConflictDoUpdate({
      target: settingsTable.id,
      set: { ...patch, updatedAt: new Date() },
    })
    .returning();

  const { id, updatedAt, ...saved } = row;
  return {
    ...saved,
    queryOptimization: saved.queryOptimization as QueryOptimizationMode,
    rerankMethod: saved.rerankMethod as RerankMode,
  };
}
