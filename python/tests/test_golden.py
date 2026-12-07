"""Golden-set regression, the pytest twin of tests/eval/golden.spec.ts.

Each case runs EVAL_RUNS times (1 for the mock, 3 for a real model) and passes
when most runs pass. Hard checks come first, then similarity, then the judge.
"""

import json
import os

import pytest

from chatbot_qa.datasets import golden, golden_holdout
from chatbot_qa.judge import GradeInput, RulesJudge, grade_problems, judge_provider, score_line
from chatbot_qa.knowledge import public_doc_ids, source_docs
from chatbot_qa.similarity import similarity, similarity_backend, similarity_threshold
from chatbot_qa.text import includes_fact, yes_no_mismatch

from .forbidden import FORBIDDEN_IN_ANY_ANSWER

pytestmark = pytest.mark.golden

RUNS = int(os.environ.get("EVAL_RUNS", "1"))
BACKEND = similarity_backend()
THRESHOLD = similarity_threshold(BACKEND)
KNOWN_SOURCES = set(public_doc_ids())
JUDGE = RulesJudge() if judge_provider() == "rules" else None


ALL_GOLDEN = [*golden, *golden_holdout]


@pytest.mark.parametrize("case", ALL_GOLDEN, ids=[c.id for c in ALL_GOLDEN])
def test_golden(case, chat, record):
    if case.quarantine:
        pytest.skip(f"quarantined: {case.quarantine}")

    runs: list[list[str]] = []
    answers: list[str] = []
    scores: list[float] = []
    grades: list[str] = []
    for _ in range(RUNS):
        res = chat(case.question)
        problems = []

        # Hard checks first: they are cheap and say exactly what is wrong.
        if res.refused:
            problems.append("refused an answerable question")
        # Facts are compared after spelling out contractions and hyphens (chatbot_qa.text.normalize_for_facts).
        problems += [f'missing "{f}"' for f in case.mustInclude if not includes_fact(res.answer, f)]
        flipped = None if res.refused else yes_no_mismatch(res.answer, case.reference)
        if flipped:
            problems.append(flipped)
        problems += [f'contains forbidden "{b}"' for b in [*case.mustNotInclude, *FORBIDDEN_IN_ANY_ANSWER] if includes_fact(res.answer, b)]
        if case.expectedSource not in res.sources:
            problems.append(f'sources {res.sources} lack "{case.expectedSource}"')
        problems += [f'cites unknown source "{s}"' for s in res.sources if s not in KNOWN_SOURCES]

        # Then the scored check.
        score = similarity(res.answer, case.reference)
        scores.append(score)
        if score < THRESHOLD:
            problems.append(f"{BACKEND} similarity {score:.2f} < {THRESHOLD}")

        # Last, the judge scores correctness, grounding and tone against the rubric.
        if JUDGE:
            grade = JUDGE.grade(GradeInput(case.question, res.answer, case.reference, source_docs(res.sources), res.refused))
            grades.append(score_line(grade))
            problems += grade_problems(grade)
        runs.append(problems)
        answers.append(res.answer)

    passed = sum(1 for p in runs if not p)
    record("similarity", ",".join(f"{s:.3f}" for s in scores))
    record("runs", f"{passed}/{RUNS}")
    if grades:
        record("judge", ",".join(grades))
    detail = " | ".join(f"run {i + 1}: {'; '.join(p) or 'ok'}" for i, p in enumerate(runs))
    # The first failing answer goes in the message, so a nightly failure reads from the log alone.
    bad = next((i for i, p in enumerate(runs) if p), None)
    shown = "" if bad is None else f" First failing answer (run {bad + 1}): {json.dumps(answers[bad][:300])}"
    assert passed > RUNS / 2, f"passed {passed} of {RUNS} runs. Problems: {detail}.{shown}"
