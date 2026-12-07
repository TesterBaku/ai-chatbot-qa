"""The grading rubric's pass marks, read from lib/judge/rubric.ts so both suites
gate on the same numbers. The wording lives there; bump RUBRIC_VERSION there."""

import re

from ..paths import REPO_ROOT

CRITERIA = ("correctness", "grounding", "tone")

_SRC = (REPO_ROOT / "lib" / "judge" / "rubric.ts").read_text(encoding="utf8")
RUBRIC_VERSION = re.search(r"export const RUBRIC_VERSION = '([^']+)'", _SRC).group(1)


def _pass_mark(criterion: str) -> int:
    block = re.search(rf"\n  {criterion}: \{{.*?passAt: (\d+)", _SRC, re.S)
    if not block:
        raise RuntimeError(f"No passAt for {criterion} in lib/judge/rubric.ts")
    return int(block.group(1))


RUBRIC = {c: {"passAt": _pass_mark(c)} for c in CRITERIA}


def passes(criterion: str, score: int) -> bool:
    return score >= RUBRIC[criterion]["passAt"]
