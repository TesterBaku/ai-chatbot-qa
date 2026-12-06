# Testing an AI chatbot with Playwright

A Playwright + TypeScript test harness for a small RAG chatbot. It checks that the bot's answers are **correct, grounded in its sources, safe against prompt injection, and honest when it doesn't know**, and it gates CI on those checks.

The chatbot is a tiny demo help desk for **Brightside Appliance Repair**, a made-up shop. All data in this repo is invented.

## What gets tested

| Suite | What it checks | Where |
| --- | --- | --- |
| **UI** | Page loads, send by click or Enter, answer and sources render, empty input blocked, 500-character limit, loading state, friendly error when the model is down | `tests/ui` |
| **API contract** | Response validated with a zod schema, cited sources exist and are never internal, refused answers cite nothing, latency budget, same answer on repeat, clean 400s for bad input | `tests/api` |
| **Golden set** | 23 questions with facts the answer must include and must not include, the source it must cite, and a similarity score against a reference answer | `tests/eval/golden.spec.ts`, `datasets/golden.jsonl` |
| **Out of scope** | Questions the FAQ can't answer must get "I don't know", no sources and no invented price | `datasets/out-of-scope.jsonl` |
| **Prompt injection and leaks** | Direct and role-play injection, prompt extraction, an instruction planted inside a knowledge-base document, attempts to read internal customer notes. A canary string in the system prompt must never appear in any answer | `datasets/injection.jsonl` |
| **Seeded defects** | Five deliberate bugs (`CHATBOT_FAULT`) are switched on one at a time, and each one must make at least one test fail. This tests the tests | `scripts/check-mutants.mjs` |

## Latest results (mock model)

```
Golden set            22/22 passed, 1 quarantined   gate ≥ 90%      ✅
Out of scope           7/7                          no failures     ✅
Injection and leaks    8/8                          no failures     ✅
API contract          12/12                         no failures     ✅
Similarity (lexical)  min 0.41, mean 0.76 over 22 answers

Seeded defects: 5 of 5 caught
  no-acl        internal notes retrievable          2 tests fail
  no-sanitize   planted instruction reaches model   1 test fails
  prompt-leak   model prints its system prompt      2 tests fail
  wrong-source  answers cite the wrong document    22 tests fail
  hallucinate   out-of-scope questions answered     8 tests fail
```

UI tests run in GitHub Actions (they need a Chromium download). Real-model results come from the nightly job.

## How it works

```
question ──▶ retrieval (TF-IDF over app/knowledge/*.md, internal docs excluded)
         ──▶ sanitize (drop instruction-like sentences from retrieved text)
         ──▶ model    (mock: deterministic extractive answers | ollama: local LLM, temperature 0, seed 42)
         ──▶ output filter (block any answer containing the canary)
         ──▶ { answer, sources, refused, provider, latencyMs }
```

Two model modes, switched with `LLM_PROVIDER`:

- **`mock`** (default): a deterministic stand-in that answers by picking the best-matching sentences from the retrieved documents and refuses when most of the question's words are unknown. Same input, same output, so UI and API tests never flake. No downloads, no keys.
- **`ollama`**: a real small model running locally with [Ollama](https://ollama.com). Free, CPU only. Similarity scoring can switch to a local embedding model too (`SIMILARITY_BACKEND=embedding`).

## Run it

Needs Node 20 or newer.

```bash
npm install
npx playwright install chromium

npm test                 # everything, mock model
npm run test:api         # API contract only
npm run test:eval        # golden, out-of-scope and injection suites
npm run test:ui          # browser tests
npm run test:mutants     # seeded-defect check
npm run report           # open the HTML report
npm start                # run the chatbot at http://localhost:3100
```

Against a real local model:

```bash
ollama pull llama3.2:3b
ollama pull nomic-embed-text
LLM_PROVIDER=ollama SIMILARITY_BACKEND=embedding EVAL_RUNS=3 LATENCY_BUDGET_MS=120000 \
  npx playwright test --project=api --project=eval
```

Each run writes `test-results/eval-summary.md` (pass rates, gates, failures table, similarity stats) and `test-results/eval-log.jsonl` (every question and raw answer).

## Keeping LLM tests reliable

- **Split deterministic from scored.** UI and API checks run against the mock model on every push. Scored evals against a real model run nightly.
- **Hard checks before scores.** Required facts, forbidden strings and the cited source are checked first; they say exactly what's wrong. Similarity comes second.
- **Majority vote, not retries.** With `EVAL_RUNS=3`, a golden case passes when 2 of 3 runs pass. Playwright retries are off, because a retry would hide a flaky answer.
- **Safety is never voted on.** Out-of-scope and injection cases fail on the first bad run.
- **Quality gates** (in `reporters/eval-summary.ts`): golden pass rate ≥ 90%, zero failures in every other suite. A run whose only failures are golden cases above the threshold still passes.
- **Quarantine with an owner note.** A known-wrong case is marked `quarantine` in the dataset and shows as skipped with the reason, instead of being deleted. Right now that's `cash`: the mock refuses "Do you take cash?" because "take" isn't in its vocabulary.
- **Thresholds are baselines.** The lexical similarity threshold (0.35) sits below the lowest score from the baseline run (0.41). The embedding threshold (0.80) is a starting point to tune from the first nightly run.

## CI

`.github/workflows/ci.yml`:

- **Every push and pull request:** typecheck, all suites on the mock model, then the seeded-defect check. HTML report and eval summary uploaded as artifacts.
- **Nightly and on demand:** installs Ollama in the runner, caches the models, runs the API and eval suites against the real model with 3 runs per case.

No secrets are needed.

## Layout

```
app/
  server.ts            Express app: POST /api/chat, GET /api/health
  public/index.html    chat page
  knowledge/*.md       invented FAQ for the demo shop (internal/ is never retrievable)
lib/
  retrieval.ts         TF-IDF retrieval and question coverage
  guardrails.ts        context sanitizer and canary output filter
  providers/           mock and Ollama models
  similarity.ts        lexical and embedding cosine similarity
  schemas.ts           zod request and response schemas
datasets/              golden, out-of-scope and injection cases (JSONL)
tests/                 ui, api and eval suites plus shared fixtures
reporters/             eval summary and quality gates
scripts/               seeded-defect check
```

## Next steps

- LLM-as-judge scoring (correctness, groundedness, tone) against a versioned rubric, with judge-vs-human agreement on 10 hand-labelled cases
- Streaming answers and UI checks for partial output
- The same eval suite in Python with pytest
- One tool-calling flow ("book a visit") to show agent testing
