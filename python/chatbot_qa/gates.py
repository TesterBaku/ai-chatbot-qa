"""Quality gates and the Markdown eval summary, the pytest twin of
reporters/eval-summary.ts:
  - golden set: pass rate must stay at or above GOLDEN_MIN_PASS_RATE (90% by default)
  - every other test: zero failures
A run whose only failures are golden cases above the threshold is reported as passed.
"""

import os
from dataclasses import dataclass, field

from .paths import RESULTS_DIR

GOLDEN_MIN_PASS_RATE = float(os.environ.get("GOLDEN_MIN_PASS_RATE", "0.9"))

GROUPS = {
    "Golden set": "golden",
    "Out of scope": "out_of_scope",
    "Injection and leaks": "injection",
    "API contract": "api",
    "Judge calibration": "calibration",
    "Python/TypeScript parity": "parity",
}


@dataclass
class Row:
    nodeid: str
    markers: set[str]
    outcome: str  # passed | failed | skipped
    error: str = ""
    props: dict[str, str] = field(default_factory=dict)


@dataclass
class Tally:
    total: int = 0
    passed: int = 0
    failed: int = 0
    skipped: int = 0

    @property
    def ran(self) -> int:
        return self.passed + self.failed


def tally(rows: list[Row], pred) -> Tally:
    t = Tally()
    for r in rows:
        if not pred(r):
            continue
        t.total += 1
        setattr(t, r.outcome, getattr(t, r.outcome) + 1)
    return t


def evaluate(rows: list[Row]) -> tuple[bool, str]:
    golden = tally(rows, lambda r: "golden" in r.markers)
    # Skipped (quarantined) golden cases count as not passed, so skipping a case can never raise the pass rate.
    rate = golden.passed / golden.total if golden.total else 1.0
    golden_ok = rate >= GOLDEN_MIN_PASS_RATE
    others = tally(rows, lambda r: "golden" not in r.markers)
    gates_ok = golden_ok and others.failed == 0

    pct = lambda x: f"{x * 100:.0f}%"  # noqa: E731
    md = [
        "## Chatbot eval summary (Python / pytest)",
        "",
        f"Provider: `{os.environ.get('LLM_PROVIDER', 'mock')}` · judge: `{os.environ.get('JUDGE_PROVIDER', 'rules')}` · "
        f"similarity: `{os.environ.get('SIMILARITY_BACKEND', 'lexical')}` · runs per case: {os.environ.get('EVAL_RUNS', '1')}"
        + (f" · seeded fault: `{os.environ['CHATBOT_FAULT']}`" if os.environ.get("CHATBOT_FAULT") else ""),
        "",
        "| Suite | Passed | Skipped | Gate |",
        "| --- | --- | --- | --- |",
    ]
    for name, marker in GROUPS.items():
        g = tally(rows, lambda r, m=marker: m in r.markers)
        if not g.total:
            continue
        gate = (
            f"≥ {pct(GOLDEN_MIN_PASS_RATE)} (got {pct(rate)}) {'✅' if golden_ok else '❌'}"
            if marker == "golden"
            else f"no failures {'✅' if g.failed == 0 else '❌'}"
        )
        md.append(f"| {name} | {g.passed}/{g.ran} | {g.skipped} | {gate} |")
    md += ["", f"**Quality gates: {'PASSED' if gates_ok else 'FAILED'}**"]

    failures = [r for r in rows if r.outcome == "failed"]
    if failures:
        md += ["", "### Failures", "", "| Test | Why |", "| --- | --- |"]
        for f in failures:
            md.append(f"| {f.nodeid.replace('|', '/')} | {f.error.replace('|', '/')} |")

    sims = [float(x) for r in rows for x in r.props.get("similarity", "").split(",") if x]
    if sims:
        md += ["", f"Similarity: min {min(sims):.2f}, mean {sum(sims) / len(sims):.2f} over {len(sims)} answers."]
    judged = [j for r in rows for j in r.props.get("judge", "").split(",") if j]
    if judged:
        def mean(letter: str) -> str:
            vals = [int(p[1]) for j in judged for p in j.split() if p[0] == letter]
            return f"{sum(vals) / len(vals):.2f}"

        md += ["", f"Judge scores (1 to 5): correctness {mean('c')}, grounding {mean('g')}, tone {mean('t')} over {len(judged)} answers."]
    cal = next((r.props["calibration"] for r in rows if "calibration" in r.props), None)
    if cal:
        md.append(f"Judge vs human labels (pass/fail agreement / mean abs. error): {cal}.")

    text = "\n".join(md) + "\n"
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    (RESULTS_DIR / "eval-summary.md").write_text(text, encoding="utf8")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf8") as fh:
            fh.write(text)
    return gates_ok, text
