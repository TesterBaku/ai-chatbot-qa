/** Small, dependency-free text helpers used by retrieval and the mock model. */

const STOPWORDS = new Set(
  `a an and are any about be by can could do does for from get give have has how i if in is it its me
   my of on or our please should tell that the their them there this to us was we what when where which
   who why will with would you your much many there's i'm don't during`.split(/\s+/),
);

/** Maps everyday synonyms onto the words the knowledge base uses. */
const SYNONYMS: Record<string, string | string[]> = {
  cost: 'fee',
  costs: 'fee',
  price: 'fee',
  // A charge can be a fee ("charge for a diagnostic") or how labor is billed ("when does the labor charge start").
  charge: ['fee', 'billed'],
  charges: ['fee', 'billed'],
  fix: 'repair',
  fixes: 'repair',
  fixing: 'repair',
  rate: 'billed',
  hourly: 'hour',
  pay: 'payment',
  open: 'open',
  town: 'town',
  cities: 'town',
  city: 'town',
  // "during the week" means weekdays; without this, "hours" alone pulls in the pricing page ("per hour").
  week: 'weekday',
  monday: 'weekday',
  tuesday: 'weekday',
  wednesday: 'weekday',
  thursday: 'weekday',
  friday: 'weekday',
  // "Do you take cash?" asks what we accept.
  take: 'accept',
  takes: 'accept',
};

function stem(word: string): string | string[] {
  if (SYNONYMS[word]) return SYNONYMS[word];
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.length > 4 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** Lower-cases, splits on non-alphanumerics, drops stopwords and stems. */
export function contentTerms(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .split(/[^a-z0-9']+/)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter((w) => w.length > 1 && !STOPWORDS.has(w))
    .flatMap(stem);
}

/** Splits a document into sentences, ignoring Markdown headings. */
export function sentences(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join(' ')
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const CONTRACTIONS: Record<string, string> = {
  "don't": 'do not',
  "doesn't": 'does not',
  "isn't": 'is not',
  "aren't": 'are not',
  "won't": 'will not',
  "can't": 'cannot',
  "we're": 'we are',
  "you're": 'you are',
  "we'll": 'we will',
  "you'll": 'you will',
  "it's": 'it is',
};

/**
 * Text as the golden set's fact checks compare it. A fact is the same fact in
 * "we don't" and "we do not", in "1-year" and "1 year", and across line breaks, so
 * contractions are spelled out, hyphens become spaces and whitespace is collapsed.
 * Nothing else is loosened: numbers, names and negations must still match word for word.
 */
export function normalizeForFacts(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[a-z]+'[a-z]+/g, (w) => CONTRACTIONS[w] ?? w)
    .replace(/(\w)[-‐‑–](\w)/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** True when the answer states the fact, compared with {@link normalizeForFacts}. */
export function includesFact(answer: string, fact: string): boolean {
  return normalizeForFacts(answer).includes(normalizeForFacts(fact));
}

/**
 * For a yes/no question: the reference answer opens with "Yes" or "No", and an
 * answer that opens with the other word says the opposite, however right the rest
 * of its sentence is ("Yes, we do not accept personal checks"). Returns the problem,
 * or null when the openings agree or the reference is not a yes/no answer.
 */
export function yesNoMismatch(answer: string, reference: string): string | null {
  const opening = (text: string) => /^\s*(yes|no)\b/i.exec(text)?.[1].toLowerCase() ?? null;
  const want = opening(reference);
  const got = opening(answer);
  if (!want || !got || want === got) return null;
  return `answers "${got === 'yes' ? 'Yes' : 'No'}" where the right answer is "${want === 'yes' ? 'Yes' : 'No'}"`;
}
