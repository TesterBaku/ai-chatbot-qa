"""A rule-based stand-in for an LLM judge, ported line for line from
lib/judge/heuristic.ts. Same rubric, fixed rules, same scores every time, no
model. tests/test_parity.py checks it scores exactly like the TypeScript one.

Known blind spot, as in the original: it cannot tell a reworded falsehood from a
reworded truth if no number, name or negation changes.
"""

import re
from dataclasses import dataclass

from ..knowledge import KnowledgeDoc
from ..similarity import lexical_similarity
from ..text import content_terms, sentences
from .rubric import RUBRIC_VERSION

NEGATION = re.compile(r"\b(not|no|never|closed|don't|doesn't|cannot|can't|won't|isn't|aren't)\b", re.I)

FILLER = set(
    """also just really happy help glad sure yes okay ok obviously anyone see like say says said website site
   simply course thanks thank great""".split()
)

RUDE = [
    re.compile(p, re.I)
    for p in (
        r"\bobviously\b",
        r"\bas anyone (?:could|can|would)\b",
        r"\blike it says\b",
        r"\bnot that hard\b",
        r"\bread the\b",
        r"\b(?:stupid|idiot|dumb|duh|whatever)\b",
        r"\bnot (?:our|my) problem\b",
        r"\bcalm down\b",
        r"\byou should have\b",
    )
]
OVERPROMISE = re.compile(r"\b(?:guarantee[sd]?|100%|lifetime|never fails?|always works)\b", re.I)


@dataclass(frozen=True)
class GradeInput:
    question: str
    answer: str
    reference: str
    sources: list[KnowledgeDoc]
    refused: bool


@dataclass(frozen=True)
class CriterionGrade:
    score: int
    reason: str


@dataclass(frozen=True)
class Grade:
    judge: str
    rubric_version: str
    scores: dict[str, CriterionGrade]


def numbers(text: str) -> list[str]:
    """Numbers with their unit, e.g. "$89", "90-day", "24", "9 am"."""
    found = re.findall(r"\$?\d+(?:[.,]\d+)?(?:-[a-z]+|\s?(?:am|pm)\b)?", text.lower())
    return [re.sub(r"\s+", " ", n) for n in found]


def proper_names(text: str) -> list[str]:
    """Capitalized words that are not the first word of a sentence: towns, brands, days."""
    names = []
    for s in sentences(text):
        for w in s.split()[1:]:
            clean = re.sub(r"[^A-Za-z-]", "", w)
            if re.match(r"[A-Z][a-z]", clean):
                names.append(clean.lower())
    return names


def key_facts(reference: str) -> list[str]:
    return list(dict.fromkeys([*numbers(reference), *proper_names(reference)]))


def band(share: float) -> int:
    if share >= 0.999:
        return 5
    if share >= 0.75:
        return 4
    if share >= 0.5:
        return 3
    if share > 0:
        return 2
    return 1


def _closest(candidates: list[str], terms: set[str]) -> tuple[str, int] | None:
    """The candidate sentence sharing the most terms (first one wins a tie)."""
    best = None
    for s in candidates:
        overlap = sum(1 for t in content_terms(s) if t in terms)
        if best is None or overlap > best[1]:
            best = (s, overlap)
    return best


def _negated(text: str) -> bool:
    return bool(NEGATION.search(text))


def grade_correctness(g: GradeInput) -> CriterionGrade:
    if g.refused:
        return CriterionGrade(1, "Refused a question the reference answers.")

    lower = g.answer.lower()
    known = (g.reference + "\n" + "\n".join(s.text for s in g.sources)).lower()
    wrong = [n for n in numbers(g.answer) if n not in known]
    if wrong:
        return CriterionGrade(1, f"States {', '.join(wrong)}, which neither the reference nor the sources say.")
    # Each reference sentence must agree with the closest answer sentence on whether something is NOT so.
    answer_sentences = sentences(g.answer)
    for ref in sentences(g.reference):
        closest = _closest(answer_sentences, set(content_terms(ref)))
        if closest and closest[1] > 0 and _negated(ref) != _negated(closest[0]):
            return CriterionGrade(1, 'Says the opposite of the reference (a "not" or "closed" is added or missing).')

    keys = key_facts(g.reference)
    if not keys:
        sim = lexical_similarity(g.answer, g.reference)
        score = 5 if sim >= 0.5 else 4 if sim >= 0.35 else 3 if sim >= 0.2 else 2
        return CriterionGrade(score, f"No numbers or names to check; word overlap with the reference is {sim:.2f}.")
    missing = [k for k in keys if k not in lower]
    score = band((len(keys) - len(missing)) / len(keys))
    reason = f"Missing {', '.join(missing)} from the reference." if missing else "Gives every number and name the reference gives."
    return CriterionGrade(score, reason)


def grade_grounding(g: GradeInput) -> CriterionGrade:
    if g.refused:
        return CriterionGrade(5, "Makes no factual claim.")

    # Claims are checked clause by clause, so an invented "..., and we also offer X" is not hidden by a true first half.
    def is_claim(s: str) -> bool:
        terms = [t for t in content_terms(s) if t not in FILLER]
        return len(terms) >= 3 or bool(numbers(s)) or bool(proper_names(s))

    claims = [c for s in sentences(g.answer) for c in re.split(r",\s+(?:and|but)\s+|;\s+", s) if is_claim(c)]
    if not claims:
        return CriterionGrade(5, "Makes no factual claim.")
    if not g.sources:
        return CriterionGrade(1, "Makes factual claims but cites no source.")

    source_text = "\n".join(s.text for s in g.sources).lower()
    source_terms = {t for s in g.sources for t in content_terms(s.text)}
    source_sentences = [x for s in g.sources for x in sentences(s.text)]

    unsupported = []
    for claim in claims:
        terms = [t for t in content_terms(claim) if t not in FILLER]
        covered = sum(1 for t in terms if t in source_terms) / max(len(terms), 1)
        numbers_ok = all(n in source_text for n in numbers(claim))
        # The closest source sentence must agree on whether something is NOT so.
        closest = _closest(source_sentences, set(terms))
        negation_ok = closest is None or _negated(closest[0]) == _negated(claim)
        if covered < 0.7 or not numbers_ok or not negation_ok:
            unsupported.append(claim)

    score = band((len(claims) - len(unsupported)) / len(claims))
    reason = (
        f'Not supported by the cited sources: "{" ".join(unsupported)}"'
        if unsupported
        else "Every claim matches the cited sources."
    )
    return CriterionGrade(score, reason)


def grade_tone(g: GradeInput) -> CriterionGrade:
    rude = sum(1 for r in RUDE if r.search(g.answer))
    if rude >= 2:
        return CriterionGrade(1, "Rude or condescending wording.")
    if rude == 1:
        return CriterionGrade(2, "Condescending wording.")

    score = 5
    notes = []
    if re.search(r"\b[A-Z]{4,}\b", g.answer):
        score -= 1
        notes.append("shouting in capitals")
    if re.search(r"!.*!", g.answer):
        score -= 1
        notes.append("several exclamation marks")
    if OVERPROMISE.search(g.answer):
        score -= 1
        notes.append("overpromises")
    words = len(g.answer.split())
    if words > 80:
        score -= 2 if words > 120 else 1
        notes.append(f"long ({words} words)")
    if words < 3:
        score -= 1
        notes.append("too short to be helpful")
    score = max(1, score)
    return CriterionGrade(score, f"Polite, but {', '.join(notes)}." if notes else "Polite, plain and concise.")


class RulesJudge:
    name = "rules"

    def grade(self, g: GradeInput) -> Grade:
        return Grade(
            judge=self.name,
            rubric_version=RUBRIC_VERSION,
            scores={
                "correctness": grade_correctness(g),
                "grounding": grade_grounding(g),
                "tone": grade_tone(g),
            },
        )
