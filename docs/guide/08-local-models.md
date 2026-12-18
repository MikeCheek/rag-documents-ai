# Local models

The Reading Room can write answers with a language model running on your
own computer instead of OpenRouter. The model requests stay local and use
your hardware. Features configured separately, such as web search and
hosted reranking, still use their configured services.

## Connecting one

1. Start a model server that speaks the OpenAI chat-completions API with
   streaming: Local AI Lab, llama.cpp's `llama-server`, LM Studio, vLLM and
   others do.
2. In **Method → General → Model**, choose **Local (OpenAI-compatible)**.
3. Enter the **API base URL**:
   - `http://localhost:<port>/v1` when the app and the model run directly
     on your computer;
   - `http://host.docker.internal:<port>/v1` when the app runs in Docker
     and the model server on the same computer (inside a container,
     `localhost` is the container itself).
4. Enter the exact **model ID** the server expects, and press **Test
   connection**: it checks for streamed answer text or reasoning.
5. If the server needs a key, set `LOCAL_LLM_API_KEY` in `.env.local`.

After that, the **OpenRouter / Local** switch under the message box changes
between the two without opening Settings.

**Agent mode** also needs the server to support tool calls, and a model
whose chat template supports tools (Qwen 2.5/3, Llama 3.1+ and others).
Recent llama.cpp versions use the model's chat template by default; older
ones need the `--jinja` flag.

See [the benchmarks](11-benchmarks.md#language-model-speed) for the RTX 4050
Laptop GPU measurements, including prompt speed, generation speed, and
the effect of keeping the model on the GPU.

## Context size

A local model usually has a much smaller context window (how much text it
reads at once) than hosted models, often 8K to 16K tokens. The app sizes
every request to fit:

- **It asks the server for the real size**, in this order: Local AI Lab's
  `/api/status`, llama.cpp's `/props`, then `/v1/models` (vLLM, LM Studio).
  It asks again every minute, so switching models is picked up. If nothing
  answers, it assumes 8,192 tokens.
- **RAG mode**: retrieved passages fit what's left after the instructions,
  the conversation and room for the answer. If needed, the neighboring text
  around passages is dropped first, then the lowest-ranked passages.
- **Agent mode**: each tool result is capped in proportion to the window.
  Before each round, the oldest tool results are replaced by a short note
  if the request wouldn't fit; if it still wouldn't, the agent must answer
  with what it has.
- **If the server still refuses** a request as too long, the app reads the
  limit from the error, remembers it, and says so: send the question again
  and older messages are compacted to fit.

About 2,500 tokens of every Agent request are instructions and tool
descriptions, so with an 8K window the agent has little room. Deep research
reads fewer pages and leans on shortened results. RAG and short agent
questions are fine at 8K; for agent and research work, 12K or more is
better.

## One request at a time

llama.cpp's server (and Local AI Lab, which runs it) splits one context
cache across its parallel slots. Two requests running together can then
each run out of room, with "Context size has been exceeded", even though
each fits the window on its own. The app sizes every request for the whole
window, so it sends local requests one after another:

- **Chat answers, agent steps, translations, follow-up questions,
  summaries and Today's extract wait in one queue.** A request keeps its
  place until its answer has finished streaming. While a summary runs, a
  chat answer starts when the summary finishes, usually within seconds.
- **If the server still reports that error before sending any output**,
  for example because another program was using the same server, the app
  waits a moment and sends the request once more. An error after output
  has started is shown as it is.
- **A health check comes first.** Before a request is sent, the app asks
  the server for its model list (`/v1/models`, which the model server
  answers itself). If it doesn't answer within 8 seconds, the request fails
  at once with "The local model server … didn't answer", instead of a
  timeout minutes later; "still loading the model" if it's starting up. A
  passing check is trusted for 20 seconds. Local AI Lab's answer for a
  model it stopped while idle ("Start the language model first") counts as
  a pass: the request itself starts the model again.
- **Image descriptions aren't queued**: Local AI Lab runs its vision model
  as a separate engine, so they can't push chat requests out of the cache.

## Reasoning models

Models such as Qwen3 and DeepSeek R1 think before answering. Their
reasoning arrives in one of two formats, a separate `reasoning_content`
field or `<think>…</think>` tags in the text, and the app reads both: it
shows the reasoning in the agent's activity panels and keeps it out of the
answer. **Deep thinking** then uses the model's own reasoning instead of a
separate review call.

Qwen3 reasons before every answer by default, which makes answers slower
to start. Adding `/no_think` to a message turns it off for that message.

## Background work with a local model

Summaries and Today's extract also use the model. If the model is stopped,
restarting or overloaded, that work waits and is retried 30 seconds later,
without counting as a failure. So you can stop the model any time; the
waiting work continues once it's back.

## Local AI Lab

Local AI Lab is a separate app that runs llama.cpp models in Docker, on
port 3500, and exposes them at `/v1`. To use it with the Reading Room in
Docker:

- Keep the Lab's port published on `127.0.0.1:3500`.
- Include `host.docker.internal` in the Lab container's `ALLOWED_HOSTS`,
  alongside `localhost,127.0.0.1`, and recreate the Lab container after
  changing it.
- Start a language model in the Lab, then use
  `http://host.docker.internal:3500/v1` in the Reading Room.

The Lab can also start the model on its own when a request arrives while
it's stopped ("start on request"), using the last settings that loaded.
The first answer then waits for the model to load, from about a minute to
a few minutes.

### Images with a local model?

Images are described by a vision model on OpenRouter (see
[Chat](02-chat.md#images-in-a-question)). The Lab's llama.cpp can run
vision models too, and this was measured on December 11, 2026 with
**Qwen3-VL 4B** (Q4_K_M, 2.8 GB with its image part), on the test laptop,
next to Qwen3 8B:

| | Qwen3-VL 4B on the CPU, locally | `muse-ember` on OpenRouter |
|---|---|---|
| Time per image | about 3 minutes and 15 seconds (1.5 minutes just to read the image, then 3–6 tokens/s) | 4–5 seconds |
| Quality on two app screenshots | detailed and well organized, but misread 3 numbers on the Ledger (8/20 for 0/20, 188.8k for 108.0k) | every number right |
| Memory | +2.8 GB of RAM: 10 of 13 GB in use | none |
| Privacy | the image stays on the PC | sent to OpenRouter |

It can't share the GPU: Qwen3 8B already uses 5.6 of its 6 GB. The other
options are worse:

- **One model for both**, Qwen3-VL 8B, doesn't fit on the 6 GB GPU with
  its image part, so part of it would run on the CPU, and every answer
  would be several times slower.
- **Swapping models** on the GPU for each image costs one to two minutes
  of loading each way, more than the CPU takes.

So it isn't worth it as the first choice for questions with an image. The
app uses it in two places where the wait matters less:

- **As the fallback** when the cloud vision model is past its daily limit
  or all busy (see [Chat](02-chat.md#when-the-cloud-limit-is-reached)).
- **For pictures inside documents**, described while the app is idle (see
  [The Shelf](04-shelf-and-reader.md#images-inside-documents)). In the app,
  a figure took about 2 minutes, model start-up included.

Local AI Lab runs it as a separate engine on the CPU, at `/vision/v1`,
next to the language model on the GPU. It starts on the first image,
which adds about a minute, and stops after 10 minutes without images,
giving the memory back. The model and its settings are set in the Lab
with `VISION_MODEL`, `VISION_CTX_SIZE` and `VISION_THREADS`. The app finds
it through the Lab's status page, or at `LOCAL_VISION_URL` for another
OpenAI-compatible vision server.

### When the model freezes

The Lab checks its model with a 1-token request when it has been quiet for
a couple of minutes, or when one request has run for 5 minutes. After two
failed checks in a row:

- if the GPU still answers, the Lab restarts the model with the same
  settings (at most 3 times in 10 minutes);
- if the GPU driver itself has frozen, a restart can't help: the Lab stops
  the model and says to press **Win+Ctrl+Shift+B** on the PC (which resets
  the graphics driver) or restart Windows.

The Reading Room shows either case in its top bar as **Local model not
responding**, with the Lab's message, so a frozen model doesn't go
unnoticed while answers and summaries wait. Background model calls give up
after 5 minutes, so one frozen model can't hold up uploads.

### Speed and GPU memory

Speed depends mostly on how much of the model fits on the GPU (the "GPU
layers" setting). Measured with Qwen3 8B on a 6 GB GPU:

| GPU layers | GPU memory | Writing speed |
|---|---|---|
| 28 | 4.4 GB | 3–9 tokens/s |
| 32 | 4.9 GB | 13–15 tokens/s |
| 36 | 5.5 GB | about 20 tokens/s |
| All (37) | 5.6 GB | about 30 tokens/s |

The fuller the GPU, the faster, but with almost no memory left, other
programs using the GPU can make the model crash with a CUDA error. The Lab
restarts it automatically; if crashes keep happening, use fewer layers.
