"""The AI-judge rubric and the rule-based judge, ported from lib/judge."""

import os

from .rubric import CRITERIA, RUBRIC, RUBRIC_VERSION, passes
from .rules import CriterionGrade, Grade, GradeInput, RulesJudge

__all__ = [
    "CRITERIA",
    "RUBRIC",
    "RUBRIC_VERSION",
    "CriterionGrade",
    "Grade",
    "GradeInput",
    "RulesJudge",
    "grade_problems",
    "judge_provider",
    "passes",
    "score_line",
]


def judge_provider() -> str:
    """JUDGE_PROVIDER: "rules" (default) or "off". The model judge lives in the TypeScript suite."""
    value = os.environ.get("JUDGE_PROVIDER", "rules")
    if value == "ollama":
        raise RuntimeError(
            "The Python suite has the rule-based judge only. Run the TypeScript suite "
            "(npx playwright test --project=judge) for the Ollama model judge, or set JUDGE_PROVIDER=rules."
        )
    return "off" if value == "off" else "rules"


def grade_problems(grade: Grade) -> list[str]:
    """Criteria scored below their pass mark, as readable problems."""
    return [
        f"judge {c} {grade.scores[c].score}/5: {grade.scores[c].reason}"
        for c in CRITERIA
        if not passes(c, grade.scores[c].score)
    ]


def score_line(grade: Grade) -> str:
    return " ".join(f"{c[0]}{grade.scores[c].score}" for c in CRITERIA)
