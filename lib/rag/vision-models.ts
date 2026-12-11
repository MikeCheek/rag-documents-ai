// The vision models, apart from lib/rag/vision.ts so the settings page can list them
// without pulling server code into the browser.

export const DEFAULT_VISION_MODEL = "meta/muse-ember-1.1:free";

/**
 * Free vision models on OpenRouter, tried in turn when the chosen one is
 * busy: free models often answer 429 (rate limited upstream) or 503.
 */
export const FREE_VISION_MODELS = [
  "meta/muse-ember-1.1:free",
  "google/gemma-4-31b-it:free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3.5-super-vl:free",
];
