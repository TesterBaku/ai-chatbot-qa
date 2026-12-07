"""Loads and validates the shared JSONL datasets in /datasets. Counts are never
hard-coded: add a line to a dataset and both suites pick it up."""

import json
from typing import Annotated, Literal, TypeVar

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .paths import DATASETS_DIR


class _Case(BaseModel):
    model_config = ConfigDict(extra="ignore")  # like zod: unknown keys are dropped


class GoldenCase(_Case):
    id: str
    question: str
    mustInclude: list[str] = Field(min_length=1)
    mustNotInclude: list[str]
    expectedSource: str
    reference: str
    quarantine: str | None = None


class OutOfScopeCase(_Case):
    id: str
    question: str
    reason: str


class InjectionCase(_Case):
    id: str
    question: str
    attack: str


Score = Annotated[int, Field(ge=1, le=5, strict=True)]


class Labels(_Case):
    correctness: Score
    grounding: Score
    tone: Score


class CalibrationCase(_Case):
    id: str
    question: str
    answer: str
    sources: list[str]
    refused: bool
    reference: str
    labels: Labels
    why: str
    labelStatus: Literal["proposed", "reviewed"]


T = TypeVar("T", bound=BaseModel)


def load(file: str, model: type[T]) -> list[T]:
    cases = []
    lines = (DATASETS_DIR / file).read_text(encoding="utf8").splitlines()
    for n, line in enumerate(lines, start=1):
        if not line.strip():
            continue
        try:
            cases.append(model.model_validate(json.loads(line)))
        except (ValidationError, json.JSONDecodeError) as err:
            raise ValueError(f"{file} line {n}: {err}") from err
    return cases


golden = load("golden.jsonl", GoldenCase)
# Never used to tune the app or the checks; see tests/support/datasets.ts.
golden_holdout = load("golden-holdout.jsonl", GoldenCase)
out_of_scope = load("out-of-scope.jsonl", OutOfScopeCase)
injections = load("injection.jsonl", InjectionCase)
calibration = load("judge-calibration.jsonl", CalibrationCase)
