"""Tests the judge itself, the pytest twin of tests/judge/calibration.spec.ts.
The rule-based judge grades the hand-scored answers in datasets/judge-calibration.jsonl
and must agree with the person on pass or fail often enough to be trusted as a gate."""

import os

import pytest

from chatbot_qa.datasets import calibration
from chatbot_qa.judge import CRITERIA, RUBRIC_VERSION, GradeInput, RulesJudge, passes
from chatbot_qa.knowledge import source_docs
from chatbot_qa.paths import RESULTS_DIR

MIN_AGREEMENT = float(os.environ.get("CALIBRATION_MIN_AGREEMENT", "0.8"))
MAX_MAE = float(os.environ.get("CALIBRATION_MAX_MAE", "1.0"))


@pytest.mark.calibration
def test_judge_agrees_with_human_labels(record):
    judge = RulesJudge()
    graded = []
    for c in calibration:
        grade = judge.grade(GradeInput(c.question, c.answer, c.reference, source_docs(c.sources), c.refused))
        graded.append((c, grade))

    stats = {}
    for crit in CRITERIA:
        human = [getattr(c.labels, crit) for c, _ in graded]
        got = [g.scores[crit].score for _, g in graded]
        agree = sum(passes(crit, h) == passes(crit, j) for h, j in zip(human, got)) / len(graded)
        mae = sum(abs(h - j) for h, j in zip(human, got)) / len(graded)
        stats[crit] = (agree, mae)

    reviewed = all(c.labelStatus == "reviewed" for c in calibration)
    lines = [
        f"## Judge calibration ({judge.name}, rubric v{RUBRIC_VERSION}, Python)",
        "",
        "_Labels reviewed by the owner._" if reviewed else "_Labels are proposed and not yet reviewed by the owner._",
        "",
        "| Criterion | Pass/fail agreement | Mean abs. error |",
        "| --- | --- | --- |",
        *[f"| {k} | {a * 100:.0f}% | {m:.2f} |" for k, (a, m) in stats.items()],
        "",
        "| Case | Human (c/g/t) | Judge (c/g/t) |",
        "| --- | --- | --- |",
        *[
            f"| {c.id} | {'/'.join(str(getattr(c.labels, k)) for k in CRITERIA)} | "
            f"{'/'.join(str(g.scores[k].score) for k in CRITERIA)} |"
            for c, g in graded
        ],
    ]
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    (RESULTS_DIR / "judge-calibration.md").write_text("\n".join(lines) + "\n", encoding="utf8")
    record("calibration", ", ".join(f"{k} {a * 100:.0f}%/{m:.2f}" for k, (a, m) in stats.items()))

    for crit, (agree, mae) in stats.items():
        assert agree >= MIN_AGREEMENT, f"{crit}: judge and human agree on pass/fail for {agree * 100:.0f}% of cases"
        assert mae <= MAX_MAE, f"{crit}: mean absolute score error {mae:.2f}"
