"""Measure the installed Local AI Lab text models on a shared workload."""

import argparse
import json
import subprocess
import time
from datetime import datetime
from pathlib import Path
from urllib.request import Request, urlopen


MODELS = {
    "Qwen3-8B-Q4_K_M.gguf": ("Qwen3 8B", 999),
    "Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf": ("Qwen2.5-Coder 7B", 999),
    "Qwen3VL-4B-Instruct-Q4_K_M.gguf": ("Qwen3-VL 4B", 999),
    "Meta-Llama-3.1-8B-Instruct-Q4_K_M.gguf": ("Llama 3.1 8B", 24),
}
CONTEXT = 12288
GENERATION_TOKENS = 128
RUNS = 3


def request(base, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = Request(base + path, data=data, headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=180) as response:
        return json.load(response)


def wait_for_model(base):
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        status = request(base, "/api/status")["llm"]
        if status["state"] == "running":
            return request(base, "/v1/models")["data"][0]["id"]
        if status["state"] not in ("starting", "stopping"):
            raise RuntimeError(status.get("message") or f"Model state is {status['state']}")
        time.sleep(2)
    raise TimeoutError("Local AI Lab did not load the model within 180 seconds")


def measure(base, model, trial):
    # Vary the first user tokens to keep a previous request's prefix cache
    # from turning the prompt-throughput result into a cache-hit measurement.
    passage = "A fictional town stores rooftop rainwater to irrigate its shared gardens. The school checks water quality weekly. Older pipes lose water during dry periods, while covered tanks reduce evaporation."
    prompt = f"Case {trial}. Summarize the trade-offs and give concrete examples.\n\n" + "\n".join(
        f"Field note {number}. {passage}" for number in range(1, 68)
    )
    start = time.perf_counter()
    answer = request(base, "/v1/chat/completions", {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": GENERATION_TOKENS,
        "ignore_eos": True,
        "temperature": 0,
        "cache_prompt": False,
        "chat_template_kwargs": {"enable_thinking": False},
    })
    elapsed = time.perf_counter() - start
    timings = answer["timings"]
    return {
        "prompt_tokens": timings["prompt_n"],
        "output_tokens": timings["predicted_n"],
        "prompt_tokens_per_second": round(timings["prompt_per_second"], 2),
        "output_tokens_per_second": round(timings["predicted_per_second"], 2),
        "request_seconds": round(elapsed, 2),
    }


def gpu_memory():
    info = subprocess.check_output([
        "nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits",
    ], text=True, timeout=10)
    return int(info.splitlines()[0])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--base", default="http://localhost:3500")
    args = parser.parse_args()
    base = args.base.rstrip("/")
    status = request(base, "/api/status")
    if status["llm"]["state"] != "running" or status["sd"]["state"] in ("running", "starting"):
        raise RuntimeError("Start the original language model and stop image generation before benchmarking")
    original = status["llm"]["config"]
    installed = {model["name"]: model for model in request(base, "/api/models")}
    results = {"date": datetime.now().astimezone().date().isoformat(), "context_tokens": CONTEXT, "models": []}
    try:
        for filename, (label, layers) in MODELS.items():
            if filename not in installed:
                print(f"Skipping {label}: file is unavailable", flush=True)
                continue
            config = {**original, "modelPath": installed[filename]["path"], "hfRepo": "",
                      "preset": "custom", "ctxSize": CONTEXT, "gpuLayers": layers,
                      "cacheTypeK": "q8_0", "cacheTypeV": "q8_0", "extraArgs": "", "noMmap": False}
            row = {"label": label, "quantization": "Q4_K_M", "gpu_layers": layers, "runs": []}
            print(f"Loading {label}", flush=True)
            try:
                start = time.perf_counter()
                request(base, "/api/engines/llm/start", {"config": config})
                model = wait_for_model(base)
                row["load_seconds"] = round(time.perf_counter() - start, 2)
                measure(base, model, 0)
                for trial in range(1, RUNS + 1):
                    result = measure(base, model, trial)
                    row["runs"].append(result)
                    print(f"{label}, run {trial}: {result['output_tokens_per_second']} tok/s", flush=True)
                row["gpu_memory_mib"] = gpu_memory()
            except (OSError, KeyError, RuntimeError) as error:
                row["error"] = str(error)
                print(f"{label}: {error}", flush=True)
            results["models"].append(row)
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    finally:
        print("Restoring original Local AI Lab configuration", flush=True)
        request(base, "/api/engines/llm/start", {"config": original})
        wait_for_model(base)


if __name__ == "__main__":
    main()
