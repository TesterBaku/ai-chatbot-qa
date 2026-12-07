"""The chatbot's knowledge files, read straight from app/knowledge. A port of lib/knowledge.ts."""

from dataclasses import dataclass
from functools import cache
from pathlib import Path

from .paths import KNOWLEDGE_DIR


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


def source_docs(ids: list[str]) -> list[KnowledgeDoc]:
    """Full text of the public documents an answer cites, for the judge to check grounding against."""
    docs = load_knowledge()
    return [d for i in ids for d in docs if d.id == i and not d.internal]
