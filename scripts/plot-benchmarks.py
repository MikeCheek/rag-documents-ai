"""Regenerate the benchmark PNGs linked from the project documentation."""

import json
from pathlib import Path
from statistics import median

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.ticker import PercentFormatter


ROOT = Path(__file__).resolve().parents[1] / "docs" / "benchmarks"
PALETTE = ["#126b70", "#4057a0", "#267a52", "#a55b35"]
INK = "#182735"
MUTED = "#52616d"


def figure(title, subtitle, columns, width=12, height=4.4):
    fig, axes = plt.subplots(1, columns, figsize=(width, height), squeeze=False)
    fig.subplots_adjust(left=0.22, right=0.98, top=0.72, bottom=0.18, wspace=0.38)
    fig.text(0.035, 0.91, title, size=20, weight="bold", color=INK)
    fig.text(0.035, 0.83, subtitle, size=10, color=MUTED)
    for ax in axes[0]:
        ax.set_axisbelow(True)
        ax.grid(axis="x", color="#e4e9ec")
        ax.spines[:].set_visible(False)
        ax.tick_params(length=0, labelcolor=MUTED, labelsize=9)
    return fig, axes[0]


def bars(ax, values, names, title, unit, colors, limit=None, label_format=None):
    y = range(len(values))
    graphic = ax.barh(y, values, height=0.60, color=colors)
    ax.set_yticks(y, names)
    ax.invert_yaxis()
    ax.set_title(title, loc="left", size=12, weight="bold", color=INK, pad=9)
    ax.set_xlabel(unit, color=MUTED, size=9)
    ax.set_xlim(0, limit or max(values) * 1.27)
    if label_format is not False:
        labels = [label_format(value) if label_format else f"{value:,.1f}" if value < 100 else f"{value:,.0f}" for value in values]
        ax.bar_label(graphic, labels=labels, padding=4, color=INK, size=9)


def save(fig, filename):
    fig.savefig(ROOT / filename, dpi=170, facecolor="white", bbox_inches="tight", pad_inches=0.25)
    plt.close(fig)


def local_models():
    data = json.loads((ROOT / "local-models.json").read_text(encoding="utf-8"))
    models = [model for model in data["models"] if len(model["runs"]) == 3 and "gpu_memory_mib" in model]
    if not models:
        raise ValueError("The local model data contains no complete runs")
    names = [model["label"] + (" · 24 GPU layers" if model["gpu_layers"] == 24 else " · full GPU") for model in models]
    fig, axes = figure("Local language model speed", f"RTX 4050 Laptop GPU · Q4_K_M · 12K context · median of 3 warm runs · {data['date']}", 3, 14)
    for index, (field, title, unit) in enumerate([
        ("prompt_tokens_per_second", "Prompt processing", "tokens / second"),
        ("output_tokens_per_second", "Text generation", "tokens / second"),
        ("request_seconds", "Request time", "seconds"),
    ]):
        values = [median(run[field] for run in model["runs"]) for model in models]
        bars(axes[index], values, names if index == 0 else [""] * len(names), title, unit, PALETTE[:len(models)])
    save(fig, "local-model-speed.png")

    fig, axes = figure("GPU offload matters on a 6 GB laptop", "Qwen3 8B · Q4_K_M · 12K context · earlier layer sweep", 2)
    names = ["28 layers", "32 layers", "36 layers", "37 layers (all)"]
    ranges = [(3.4, 8.6), (12.7, 14.5), (19.5, 20.5), (29, 30)]
    rates = [sum(pair) / 2 for pair in ranges]
    bars(axes[0], rates, names, "Text generation", "tokens / second", PALETTE, 36, label_format=False)
    axes[0].errorbar(rates, range(len(rates)), xerr=[(high - low) / 2 for low, high in ranges],
                     color=INK, capsize=3, fmt="none")
    for index, (low, high) in enumerate(ranges):
        axes[0].annotate(f"{low:g}–{high:g}", (high, index), xytext=(6, 0), textcoords="offset points",
                         va="center", color=INK, size=9)
    bars(axes[1], [4.4, 4.9, 5.5, 5.6], [""] * len(names), "GPU memory in use", "GB (as recorded)", PALETTE, 7)
    save(fig, "qwen3-gpu-offload.png")


def retrieval():
    experiments = [
        ("e5-small · 180 words", 78, 90), ("e5-small · 300 words", 70, 90),
        ("e5-small · 350 words", 70, 93), ("e5-base · 180 words", 75, 90),
        ("e5-base · 300 words", 80, 90), ("e5-base · 350 words", 75, 93),
    ]
    fig, axes = figure("Retrieval by embedding model and passage size", "Historical vector-only experiment · 40 answerable questions · CPU inside Docker", 2, height=5)
    names = [row[0] for row in experiments]
    colors = [PALETTE[0]] * 3 + [PALETTE[1]] * 3
    for index, title in enumerate(["Correct document at rank 1", "Correct document in top 5"]):
        ax = axes[index]
        bars(ax, [row[index + 1] for row in experiments], names if index == 0 else [""] * len(names), title,
             "share of questions", colors, 105, label_format=lambda value: f"{value}%")
        ax.xaxis.set_major_formatter(PercentFormatter(100, decimals=0))
    save(fig, "embedding-retrieval.png")


def quality_comparison():
    data = json.loads((ROOT / "model-quality.json").read_text(encoding="utf-8"))
    profiles = data["profiles"]
    cases = data["cases"]
    fig, axes = figure("Local and hosted model quality", f"{cases} synthetic cases · matched questions and mock tools · {data['date']}", 3, 14)
    for index, (field, title, unit, limit) in enumerate([
        ("substantive_correct", "Substantive accuracy", "cases correct", cases * 1.20),
        ("strict_pass", "Strict pass", "cases passed", cases * 1.20),
        ("median_seconds", "Median response", "seconds", None),
    ]):
        labels = [profile["label"] if index == 0 else "" for profile in profiles]
        formatter = (lambda value: f"{value}/{cases}") if index < 2 else (lambda value: f"{value:.2f}")
        bars(axes[index], [profile[field] for profile in profiles], labels, title, unit,
             PALETTE[:len(profiles)], limit, label_format=formatter)
    save(fig, "model-quality-latency.png")


if __name__ == "__main__":
    local_models()
    retrieval()
    quality_comparison()
