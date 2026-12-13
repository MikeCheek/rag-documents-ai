# Reading Room improvements

## First: validate the router in ordinary use

The saved replay shows that prefetching improves the document path. The
local synthetic trials establish that the app can call the web tool and
record first-source telemetry. A live run still needs enough labeled Agent
turns to measure unnecessary lookups and finished-answer latency on the
current policy. Capture the route, tool attempts and model configuration
from existing local records. Review user intent before assigning a label.
Keep the current deterministic router until that comparison shows where a
more expensive classifier would help.

## Make the job queue responsive under load

The earlier benchmark saw page loads rise from about 0.2 to 5 seconds
while re-embedding the library. Since retrieval and embedding share the
CPU, try a bounded embedding thread count and report the change in both
page latency and total indexing time. Preserve upload priority and keep
throughput settings configurable. Record PDF extraction, OCR, embeddings
and summarization separately so the slow stage is visible.

## Compare model quality and speed together

The model benchmark measures token generation on warm requests. Add a
small public fixed set with document-grounded answers, citation checks,
and native tool calls. Report success rate, time to the first visible
token, time to a finished answer, steady GPU memory and the prompt size
for each model. Test 8K and 12K contexts where they fit. This makes it
possible to recommend a fast model for simple chat and a more reliable
one for Agent mode based on measured outcomes.

## Improve database recovery and upgrades

Keep canonical SQL tested against a clean database and a small saved
fixture from the previous release. Run restore drills into a separate
database with the existing backup format and validate document counts,
chat history, settings, and a sample retrieval before switching over.
For future column rewrites or backfills, estimate the locking time on a
realistic dataset and schedule the change separately from app startup.

## Add direct hosted provider configuration when needed

OpenRouter already reaches hosted models, and Settings supports a local
OpenAI-compatible endpoint. For users with direct OpenAI or Anthropic API
keys, a provider selector can reuse the existing model, streaming, and
tool loop interfaces, with provider-specific connection and tool tests.
Keep credentials on the server and verify each provider's tool and context
capabilities before making it the default.
