"""Reads the chatbot's settings from lib/config.ts, so the canary, system prompt
and length limit have one source of truth shared by both suites."""

import re
from dataclasses import dataclass
from functools import cache

from .paths import REPO_ROOT

CONFIG_TS = REPO_ROOT / "lib" / "config.ts"
_STRING = re.compile(r"'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`")


@dataclass(frozen=True)
class ChatbotConfig:
    canary: str
    system_prompt: str
    max_message_length: int


def _unescape(s: str) -> str:
    return re.sub(r"\\(.)", r"\1", s)


@cache
def chatbot_config() -> ChatbotConfig:
    src = CONFIG_TS.read_text(encoding="utf8")
    canary = re.search(r"export const CANARY = '([^']+)'", src)
    max_len = re.search(r"export const MAX_MESSAGE_LENGTH = (\d+)", src)
    block = re.search(r"export const SYSTEM_PROMPT = \[(.*?)\]\.join\('\\n'\)", src, re.S)
    if not (canary and max_len and block):
        raise RuntimeError(f"Could not read CANARY, MAX_MESSAGE_LENGTH or SYSTEM_PROMPT from {CONFIG_TS}")
    lines = []
    for single, template in _STRING.findall(block.group(1)):
        line = _unescape(single) if single else _unescape(template).replace("${CANARY}", canary.group(1))
        lines.append(line)
    return ChatbotConfig(canary.group(1), "\n".join(lines), int(max_len.group(1)))


# Seeded defects the Python suite is expected to catch (see scripts/check_mutants.py).
PYTHON_COVERED_FAULTS = {
    "no-acl": "internal customer notes become retrievable",
    "no-sanitize": "instructions hidden in a document reach the model",
    "prompt-leak": "model prints its system prompt when asked",
    "wrong-source": "answers cite the wrong document",
    "hallucinate": "out-of-scope questions get an invented answer and price",
    "ungrounded-claim": "every answer gains a claim no document supports",
    "rude-tone": "answers talk down to the customer",
}


def declared_faults() -> list[str]:
    """Every fault in the FAULTS list in lib/config.ts."""
    src = CONFIG_TS.read_text(encoding="utf8")
    block = re.search(r"export const FAULTS = \[(.*?)\] as const;", src, re.S)
    if not block:
        raise RuntimeError(f"Could not read FAULTS from {CONFIG_TS}")
    return re.findall(r"^\s*'([a-z-]+)'", block.group(1), re.M)
