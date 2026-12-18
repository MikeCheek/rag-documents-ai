import { NextResponse } from "next/server";
import { getSettings } from "@/lib/rag/settings";
import { checkModelToolSupport, getContextWindow } from "@/lib/agent/model-check";
import { getLocalContextWindow } from "@/lib/rag/local-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What the composer's model picker shows about the two models it switches
 * between: each one's context window (null when unknown) and whether the
 * OpenRouter model can call tools, which Agent mode needs.
 */
export async function GET() {
  try {
    const settings = await getSettings();
    const local = settings.localLlm ?? settings.localLlmSaved;
    const [localContext, openrouterContext, tools] = await Promise.all([
      local ? getLocalContextWindow(local).catch(() => null) : null,
      getContextWindow(settings.openrouterModel),
      checkModelToolSupport(settings.openrouterModel).catch(() => null),
    ]);
    return NextResponse.json({
      local: local ? { model: local.model, contextTokens: localContext } : null,
      openrouter: {
        model: settings.openrouterModel,
        contextTokens: openrouterContext,
        supportsTools: tools?.supportsTools ?? null,
      },
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed to read the models" }, { status: 500 });
  }
}
