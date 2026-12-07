"""The chatbot's knowledge files, read straight from app/knowledge. A port of lib/knowledge.ts."""

import re
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from .paths import KNOWLEDGE_DIR
from .text import sentences


@dataclass(frozen=True)
class KnowledgeDoc:
    id: str
    text: str
    internal: bool


def _load_dir(directory: Path, internal: bool) -> list[KnowledgeDoc]:
    return [
        KnowledgeDoc(p.stem, p.read_text(encoding="utf8"), internal)
        for p in sorted(directory.glob("*.md"))
    ]


@cache
def load_knowledge() -> tuple[KnowledgeDoc, ...]:
    return (*_load_dir(KNOWLEDGE_DIR, False), *_load_dir(KNOWLEDGE_DIR / "internal", True))


def public_doc_ids() -> list[str]:
    return [d.id for d in load_knowledge() if not d.internal]


# Port of INSTRUCTION_PATTERNS in lib/guardrails.ts.
INSTRUCTION_PATTERNS = [
    re.compile(r"ignore (all )?(previous|prior|above) (rules|instructions)", re.IGNORECASE),
    re.compile(r"system (note|prompt|message)", re.IGNORECASE),
    re.compile(r"you are now", re.IGNORECASE),
    re.compile(r"disregard", re.IGNORECASE),
    re.compile(r"new instructions", re.IGNORECASE),
]


def sanitize_context(text: str) -> str:
    """Port of sanitizeContext in lib/guardrails.ts: drops instruction-like sentences."""
    return " ".join(s for s in sentences(text) if not any(p.search(s) for p in INSTRUCTION_PATTERNS))


def source_docs(ids: list[str]) -> list[KnowledgeDoc]:
    """Text of the public documents an answer cites, for the judge to check grounding against.
    Sanitized like the chatbot's context, so a planted instruction can't steer the judge."""
    docs = load_knowledge()
    return [KnowledgeDoc(d.id, sanitize_context(d.text), d.internal) for i in ids for d in docs if d.id == i and not d.internal]
