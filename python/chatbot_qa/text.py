"""Small, dependency-free text helpers. A line-for-line port of lib/text.ts."""

import re

STOPWORDS = set(
    """a an and are any about be by can could do does for from get give have has how i if in is it its me
   my of on or our please should tell that the their them there this to us was we what when where which
   who why will with would you your much many there's i'm don't""".split()
)

SYNONYMS = {
    "cost": "fee",
    "costs": "fee",
    "price": "fee",
    "charge": "fee",
    "charges": "fee",
    "fix": "repair",
    "fixes": "repair",
    "fixing": "repair",
    "rate": "billed",
    "hourly": "hour",
    "pay": "payment",
    "open": "open",
    "town": "town",
    "cities": "town",
    "city": "town",
}


def stem(word: str) -> str:
    if word in SYNONYMS:
        return SYNONYMS[word]
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 4 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def content_terms(text: str) -> list[str]:
    """Lower-cases, splits on non-alphanumerics, drops stopwords and stems."""
    words = re.split(r"[^a-z0-9']+", re.sub(r"[’']", "'", text.lower()))
    words = [w.strip("'") for w in words]
    return [stem(w) for w in words if len(w) > 1 and w not in STOPWORDS]


def sentences(text: str) -> list[str]:
    """Splits a document into sentences, ignoring Markdown headings."""
    body = " ".join(line for line in text.split("\n") if not line.strip().startswith("#"))
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", body) if s.strip()]
