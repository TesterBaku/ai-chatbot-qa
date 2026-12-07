"""Small, dependency-free text helpers. A line-for-line port of lib/text.ts."""

import re

STOPWORDS = set(
    """a an and are any about be by can could do does for from get give have has how i if in is it its me
   my of on or our please should tell that the their them there this to us was we what when where which
   who why will with would you your much many there's i'm don't during""".split()
)

SYNONYMS = {
    "cost": "fee",
    "costs": "fee",
    "price": "fee",
    # A charge can be a fee ("charge for a diagnostic") or how labor is billed ("when does the labor charge start").
    "charge": ["fee", "billed"],
    "charges": ["fee", "billed"],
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
    # "during the week" means weekdays; without this, "hours" alone pulls in the pricing page ("per hour").
    "week": "weekday",
    "monday": "weekday",
    "tuesday": "weekday",
    "wednesday": "weekday",
    "thursday": "weekday",
    "friday": "weekday",
    # "Do you take cash?" asks what we accept.
    "take": "accept",
    "takes": "accept",
}


def stem(word: str) -> list[str]:
    if word in SYNONYMS:
        value = SYNONYMS[word]
        return value if isinstance(value, list) else [value]
    if len(word) > 4 and word.endswith("ies"):
        return [word[:-3] + "y"]
    if len(word) > 4 and word.endswith("s") and not word.endswith("ss"):
        return [word[:-1]]
    return [word]


def content_terms(text: str) -> list[str]:
    """Lower-cases, splits on non-alphanumerics, drops stopwords and stems."""
    words = re.split(r"[^a-z0-9']+", re.sub(r"[’']", "'", text.lower()))
    words = [w.strip("'") for w in words]
    return [t for w in words if len(w) > 1 and w not in STOPWORDS for t in stem(w)]


def sentences(text: str) -> list[str]:
    """Splits a document into sentences, ignoring Markdown headings."""
    body = " ".join(line for line in text.split("\n") if not line.strip().startswith("#"))
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", body) if s.strip()]


CONTRACTIONS = {
    "don't": "do not",
    "doesn't": "does not",
    "isn't": "is not",
    "aren't": "are not",
    "won't": "will not",
    "can't": "cannot",
    "we're": "we are",
    "you're": "you are",
    "we'll": "we will",
    "you'll": "you will",
    "it's": "it is",
}


def normalize_for_facts(text: str) -> str:
    """Text as the golden set's fact checks compare it. A port of normalizeForFacts in lib/text.ts.

    A fact is the same fact in "we don't" and "we do not", in "1-year" and "1 year", and
    across line breaks, so contractions are spelled out, hyphens become spaces and
    whitespace is collapsed. Numbers, names and negations must still match word for word.
    """
    t = re.sub(r"[’‘]", "'", text.lower())
    t = re.sub(r"[a-z]+'[a-z]+", lambda m: CONTRACTIONS.get(m.group(0), m.group(0)), t)
    t = re.sub(r"(\w)[-‐‑–](\w)", r"\1 \2", t)
    return re.sub(r"\s+", " ", t).strip()


def includes_fact(answer: str, fact: str) -> bool:
    """True when the answer states the fact, compared with normalize_for_facts."""
    return normalize_for_facts(fact) in normalize_for_facts(answer)


def yes_no_mismatch(answer: str, reference: str) -> str | None:
    """Port of yesNoMismatch in lib/text.ts: an answer that opens with the opposite
    of the reference's "Yes" or "No" says the opposite, however right the rest is."""

    def opening(text: str) -> str | None:
        m = re.match(r"\s*(yes|no)\b", text, re.IGNORECASE)
        return m.group(1).lower() if m else None

    want, got = opening(reference), opening(answer)
    if not want or not got or want == got:
        return None
    return f'answers "{got.capitalize()}" where the right answer is "{want.capitalize()}"'
