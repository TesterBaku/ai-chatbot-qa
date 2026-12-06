/** Small, dependency-free text helpers used by retrieval and the mock model. */

const STOPWORDS = new Set(
  `a an and are any about be by can could do does for from get give have has how i if in is it its me
   my of on or our please should tell that the their them there this to us was we what when where which
   who why will with would you your much many there's i'm don't`.split(/\s+/),
);

/** Maps everyday synonyms onto the words the knowledge base uses. */
const SYNONYMS: Record<string, string> = {
  cost: 'fee',
  costs: 'fee',
  price: 'fee',
  charge: 'fee',
  charges: 'fee',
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
};

function stem(word: string): string {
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
    .map(stem);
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
