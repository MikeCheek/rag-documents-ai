# Benchmarks

These are the measurements made while tuning the Reading Room, with the
hardware they ran on. They explain why the defaults are what they are.
They are small-scale tests on one library, not general benchmarks: treat
differences of one or two questions as noise.

## Test machine

| Part | Details |
|---|---|
| Computer | ASUS Vivobook 16X (K3605ZU), a laptop |
| CPU | Intel Core i7-12650H: 10 cores (6 performance, 4 efficient), 16 threads |
| RAM | 16 GB |
| GPU | NVIDIA GeForce RTX 4050 Laptop GPU, 6,141 MiB, driver 621.47 |
| System | Windows 11, Docker Desktop on WSL 2 (16 threads and 12.7 GB available to containers) |
| Retrieval test library | 32 documents (papers, two textbooks, articles), about 7,000 passages, 6.2 million characters |

The embedding model, keyword search and reranking run on the CPU, inside
the app's container. The language model runs on the GPU (partly on the
CPU when it doesn't fit) through Local AI Lab and llama.cpp.

## Retrieval quality

### How it's measured

`npm run eval:generate` had a model write 40 questions from random
passages of the library, each answerable by one known document, plus 4
questions none of the documents answer. `npm run eval` then searches each
question and records where the right document lands:

- **hit@1**: the right document is the first result;
- **hit@5**: it's among the first 5, which is what the answer is written
  from;
- **MRR** (mean reciprocal rank): 1 for first place, 1/2 for second and so
  on, averaged; higher is better.

Some generated questions are vague ("what does this study propose?"), so
no search can place them; they cap the scores below 100%. Reranking was
local BM25 (Cohere was left out to save its quota).

### Passage size and embedding model

Each variant split and embedded the whole library in memory, with a
simpler search than the app's (no keyword half):

| Embedding model | Passage size | hit@1 | hit@5 | MRR |
|---|---|---|---|---|
| **e5-small** (default) | **180 words** | **78%** | 90% | 0.81 |
| e5-small | 300 words | 70% | 90% | 0.78 |
| e5-small | 350 words | 70% | 93% | 0.79 |
| e5-base | 180 words | 75% | 90% | 0.81 |
| e5-base | 300 words | 80% | 90% | 0.84 |
| e5-base | 350 words | 75% | 93% | 0.82 |

![Top-1 and top-5 retrieval accuracy for e5-small and e5-base](../benchmarks/embedding-retrieval.png)

- The larger e5-base was at best one question better, within noise, and
  took about 3 times as long to embed each passage. So the default stays
  e5-small.
- For e5-small, 180-word passages put the right document first most often.

### The live library, with the app's full search

| Setup | hit@1 | hit@5 |
|---|---|---|
| 350-word passages, 12 candidates (before) | 73% | 88% |
| 180-word passages, 12 candidates | 70% | 80% |
| 180-word passages, 24 candidates (current) | 70% | 88% |

The experiment's gain for 180-word passages didn't carry over to the
app's hybrid search: the result is about the same as before (one question
out of 40). Smaller passages needed more candidates to cover the same
amount of text, hence 24. They were kept because each answer sends the
model half as much text, which leaves room in a local model's small
context window, and citations point to a narrower spot.

### The retrieval check

On the same questions, the check before answering:

- let through 37 of the 40 answerable questions (the 3 it stopped were
  vague questions no search could answer);
- flagged 3 of the 4 unanswerable ones.

### The local reranker

`bge-reranker-base` running on the CPU took 3 to 6 seconds per question and
didn't improve the ranking over BM25 on these questions. It's available as
"Local model", but not the default.

## Language model speed

### Four installed models on the same laptop

Measured on December 13, 2026 using Local AI Lab and llama.cpp build 13186
(`d3178706c`). All models used Q4_K_M weights, a 12,288-token context, and
Q8_0 key and value caches. Each read the same synthetic text workload
(about 2,800 tokens, depending on tokenizer) and generated 128 tokens with
reasoning disabled. One warm-up preceded three measured requests. Median
request time includes the local API round trip. GPU memory is whole-device
usage after the requests, so it includes desktop and other allocations.

![Prompt processing, text generation and elapsed request time by local model](../benchmarks/local-model-speed.png)

| Model | GPU offload | Prompt tokens/s | Generated tokens/s | Median request | GPU memory in use |
|---|---|---:|---:|---:|---:|
| Qwen3 8B | All layers | 1,317 | 29.6 | 10.6 s | 5,605 MiB |
| Qwen2.5-Coder 7B | All layers | 1,367 | 32.3 | 8.7 s | 4,793 MiB |
| Qwen3-VL 4B | All layers | 2,039 | 43.4 | 8.2 s | 3,565 MiB |
| Llama 3.1 8B | 24 GPU layers | 770 | 6.5 | 26.1 s | 4,131 MiB |

This compares text throughput. The Qwen3-VL run used text input only.
Answer quality, citation accuracy, image performance and native tool-call
reliability require separate tests. The Llama run used the previously stable
24-layer configuration. Higher Llama offload had caused CUDA errors.

[Per-run measurements](../benchmarks/local-models.json) include load times.
Model loading depends heavily on filesystem caching and other work on the
machine, so the chart focuses on warm requests.

### Qwen3 8B by GPU layers

Qwen3 8B (Q4_K_M, 37 layers) with a 12K context. Each setting read the
same prompt of about 2,800 tokens (the size of a RAG question with its
passages) and wrote the same answer three times, with reasoning off:

| GPU layers | GPU memory | Reading the prompt | Writing the answer |
|---|---|---|---|
| 28 | 4.4 GB | 712 tokens/s | 3.4–8.6 tokens/s |
| 32 | 4.9 GB | 923 tokens/s | 12.7–14.5 tokens/s |
| 36 | 5.5 GB | 1,178 tokens/s | 19.5–20.5 tokens/s |
| **All (37)** | **5.6 GB** | **1,218 tokens/s** | **29–30 tokens/s** |

![Measured Qwen3 generation rates and GPU memory at four offload settings](../benchmarks/qwen3-gpu-offload.png)

With the whole model on the GPU, a 300-token answer takes about 10
seconds, against about a minute at 28 layers. Local AI Lab's General
preset now uses all layers. It leaves about 0.5 GB of GPU memory free, so
other programs using the GPU can cause a crash; at 36 layers there's a
little more margin.

### Llama 3.1 8B

These are the earlier observations from before the matched workload above.

- **24 GPU layers**: about 7 tokens/s writing, stable.
- **30 GPU layers**: crashed with a CUDA error during a normal request.
- **Memory-mapped loading** (`mmap` on): loading took 6–22 seconds instead
  of about 100, but writing dropped to about 3 tokens/s, because the
  layers on the CPU read the model file from disk. So the Lab keeps it off.

### Loading a model

| Where the model file is | Load time (Llama 3.1 8B, 4.6 GB) |
|---|---|
| `C:\models`, shared into Docker from Windows | 193 s |
| A Docker volume (inside WSL) | about 105 s, about 60 s when loaded recently |

So the Lab's language models now live in Docker volumes. This load time is
also how long the first question waits when the Lab starts a stopped model
on request.

## End-to-end timings

### Answers with a local model

Llama 3.1 8B (24 GPU layers) answered the 44 test questions in RAG mode:

- **Time per answer**: median 21 seconds over the first 16 questions. The
  later ones ran alongside the passage-size experiment, which kept the CPU
  busy, and a model crash and restart; the median over all 44 is 61
  seconds, which overstates normal use.
- **Unanswerable questions**: all 4 were declined ("the documents don't
  cover…") instead of being answered from general knowledge.
- **Citation check**: 9 flagged sentences in 6 of the 44 answers.
- The answers haven't been graded for correctness yet
  (`npm run eval:answers -- --judge-only …`).

### Background work

| Task | Time |
|---|---|
| Summary of one document, Llama 3.1 8B at 20 GPU layers | about 3 minutes (6,000–7,000 tokens read) |
| Today's extract, Qwen3 8B on the GPU | under 2 minutes |
| Re-splitting and re-embedding all 32 documents (about 7,000 passages) | about 45 minutes, the largest book (2,192 passages) about 5 minutes |

While re-embedding, the app uses most CPU threads (about 800% CPU) and
pages take about 5 seconds to load instead of 0.2.

### Building the Docker image

| | Time |
|---|---|
| Before reordering the Dockerfile | 35–45 minutes (the embedding model was downloaded on every build, and Next.js compiled for up to 21 minutes) |
| After (packages and models cached) | 3–8 minutes for a code change |

## Agent source routing

The local Qwen3 8B benchmark covered 116 labeled questions against 46
documents. On a replay with the first implemented rules and recorded baseline
steps, the results were:

| First source | Recorded agent | Replayed router |
|---|---:|---:|
| Exactly right | 76/116 | 111/116 |
| At least one right source | 92/116 | 113/116 |
| Searched the documents for document questions | 22/42 | 39/42 |
| Looked in both places when both were needed | 0/17 | 15/17 |
| Looked up a question that needed no lookup | 0/30 | 0/30 |

The held-out set reached at least one right source on 44 of 46 questions.
The replay uses stored similarities and first steps. A live run must still
check provider behavior, and reviewed traffic must establish real-query
accuracy and time to a finished answer. See the [design and rollout
criteria](../design/agent-router.md).

In the live Qwen3 8B probe, the original forced prompt missed the web on a
mixed-source question. With the bounded fallback, a retest recorded both
sources and took about 16 seconds for the first step, versus 34 seconds
for one run with routing off. The probe did not execute the web request.

The first observation cohort contained 31 labeled turns. Its recorded
agent reached a correct first source on 23 turns, with a 46.32-second
median finished-answer time. Replaying the revised router and the
recorded fallback reached 29 turns. The revised rules added zero
unnecessary lookups. The fallback still accounts for 2 unnecessary
lookups out of 18 no-lookup turns. This replay is a tuning result, and
the timing figure is the observation baseline for a future comparison.

A separate historical cohort compared 31 finished answers from both
arms using the same local model and recorded web responses. Policy 3
reached a correct first source on 28/31 turns versus 18/31 with routing
off. Median time was 53.90 seconds versus 56.44 seconds. It made two
unnecessary lookups in ten direct tasks. Both were avoided in targeted
policy 4 retests. Live web latency and policy 4 accuracy on new traffic
remain to be measured. See the [design review](../design/agent-router.md#when-to-call-it-done).

## Reproducing them

- Local models: with Local AI Lab running and its four GGUF files installed,
  run `python scripts/benchmark-local-models.py docs/benchmarks/local-models.json`.
  This switches the active model while measuring and restores the original
  configuration afterwards. Allow a few minutes for each model load.
- Charts: install Matplotlib and run `python scripts/plot-benchmarks.py`.
  This regenerates the PNGs from the current per-run data and the historical
  retrieval and offload measurements in the plotting script.
- Retrieval: `npm run eval:generate`, then `npm run eval` (add `--check`
  for the retrieval check, `--no-cohere` to skip Cohere).
- Passage sizes and embedding models: `npm run eval:index`.
- Answers: `npm run eval:answers -- --no-judge --label <name>`, then grade
  with `--judge-only eval/results/answers-<name>.json`.
- Agent routing: add labeled cases to the private `eval/routing.json`
  file. Each needs `question` and `label` (`docs`, `web`, `both`, or
  `none`). Include `previousQuestion` for follow-ups. Run
  `npm run eval:routing`. Add `--threshold` to sweep cutoffs or
  `--agent` to compare actual model first steps without executing the
  model's tool requests. Use `--recorded` for cached `topSimilarity`
  values and optional `baseline` route labels.
- Live rollout: use `AGENT_ROUTER=observe` to collect a baseline. To
  compare with routed traffic, label saved answers by assistant
  `messageId` and run `npm run eval:routing -- --observed`. The report
  uses the actual first source and the time to a finished answer.
- Paired replay: run `npm run eval:routing -- <labels.json> --paired`
  with the labeled assistant message IDs and a configured local model.
  Each saved question runs with routing off and on, in alternating order,
  using the same trimmed history and local reranker. The replay times
  completed answers. Web calls use evidence recorded with the original
  turn, so the timing excludes live web requests. Custom and MCP tools,
  Python execution, and memory writes are disabled. The replay records
  only metrics in
  `eval/results/routing-paired.jsonl`. A rerun resumes from that file.

Against the Docker app's database, prefix them with
`DATABASE_URL=postgresql://rag:rag@127.0.0.1:5433/rag`.
