"""Checks the Python port against the TypeScript original on the shared data:
the rule-based judge must give the same scores, and the text helpers the same
terms, sentences and similarity. If someone changes one side only, this fails."""

import json
import subprocess

import pytest

from chatbot_qa.datasets import calibration, golden
from chatbot_qa.judge import CRITERIA, GradeInput, RulesJudge
from chatbot_qa.knowledge import load_knowledge, sanitize_context, source_docs
from chatbot_qa.paths import REPO_ROOT
from chatbot_qa.similarity import lexical_similarity
from chatbot_qa.text import content_terms, sentences, yes_no_mismatch

pytestmark = pytest.mark.parity
JUDGE = RulesJudge()


@pytest.fixture(scope="module")
def ts():
    run = subprocess.run(
        ["npx", "tsx", "python/parity/ts_reference.ts"],
        cwd=REPO_ROOT, capture_output=True, text=True, timeout=120, check=False,
    )
    assert run.returncode == 0, run.stderr[-2000:]
    return json.loads(run.stdout)


def _scores(g: GradeInput) -> dict[str, int]:
    grade = JUDGE.grade(g)
    return {c: grade.scores[c].score for c in CRITERIA}


@pytest.mark.parametrize("case", calibration, ids=[c.id for c in calibration])
def test_judge_scores_match_on_calibration_answers(ts, case):
    got = _scores(GradeInput(case.question, case.answer, case.reference, source_docs(case.sources), case.refused))
    assert got == ts["calibration"][case.id]


@pytest.mark.parametrize("case", golden, ids=[c.id for c in golden])
def test_judge_and_text_helpers_match_on_golden_references(ts, case):
    expected = ts["golden"][case.id]
    got = _scores(GradeInput(case.question, case.reference, case.reference, source_docs([case.expectedSource]), False))
    assert got == expected["judge"]
    assert content_terms(case.question) == expected["terms"]
    assert lexical_similarity(case.question, case.reference) == pytest.approx(expected["similarity"], abs=1e-12)


def test_sentence_splitting_matches_on_every_knowledge_document(ts):
    assert {d.id: sentences(d.text) for d in load_knowledge()} == ts["knowledge"]


def test_context_sanitizer_matches_on_every_knowledge_document(ts):
    assert {d.id: sanitize_context(d.text) for d in load_knowledge()} == ts["sanitized"]


def test_yes_no_check_matches_on_every_calibration_answer(ts):
    assert {c.id: yes_no_mismatch(c.answer, c.reference) for c in calibration} == ts["yesNo"]
