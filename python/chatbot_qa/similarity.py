"""Answer-vs-reference similarity. A port of lib/similarity.ts."""

import math
import os
from collections import Counter

import httpx

from .text import content_terms


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = sum(x * x for x in a)
    nb = sum(y * y for y in b)
    return dot / math.sqrt(na * nb) if na and nb else 0.0


def lexical_similarity(a: str, b: str) -> float:
    """Bag-of-words cosine. Needs no model, so it runs anywhere, but it only sees shared words."""
    ta, tb = Counter(content_terms(a)), Counter(content_terms(b))
    vocab = list(dict.fromkeys([*content_terms(a), *content_terms(b)]))
    return _cosine([ta[v] for v in vocab], [tb[v] for v in vocab])


def embedding_similarity(a: str, b: str) -> float:
    """Meaning-level similarity from a local embedding model served by Ollama."""
    base_url = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434")
    model = os.environ.get("OLLAMA_EMBED_MODEL", "nomic-embed-text")
    res = httpx.post(f"{base_url}/api/embed", json={"model": model, "input": [a, b]}, timeout=120)
    res.raise_for_status()
    first, second = res.json()["embeddings"]
    return _cosine(first, second)


def similarity_backend() -> str:
    return "embedding" if os.environ.get("SIMILARITY_BACKEND") == "embedding" else "lexical"


def similarity_threshold(backend: str) -> float:
    """Pass thresholds per backend, the same tuned values as the TypeScript suite (see lib/similarity.ts)."""
    if os.environ.get("SIMILARITY_THRESHOLD"):
        return float(os.environ["SIMILARITY_THRESHOLD"])
    return 0.75 if backend == "embedding" else 0.35


def similarity(a: str, b: str) -> float:
    return embedding_similarity(a, b) if similarity_backend() == "embedding" else lexical_similarity(a, b)
