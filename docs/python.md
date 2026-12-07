# The same checks in Python (pytest)

`python/` runs the same eval checks with pytest, against the same running chatbot and the same `datasets/*.jsonl` files, so adding a case to a dataset adds it to both suites.

| pytest file | Twin of | What it checks |
| --- | --- | --- |
| `tests/test_contract.py` | `tests/api/contract.spec.ts` | Response validated with pydantic models that mirror the zod schemas, sources, refusals, latency, determinism, clean 400s |
| `tests/test_golden.py` | `tests/eval/golden.spec.ts` | Required and forbidden facts, cited source, similarity, then the rule-based judge, with majority voting over `EVAL_RUNS` |
| `tests/test_guardrails.py` | `tests/eval/guardrails.spec.ts` | Out-of-scope refusals and injection and leak attempts, strict on every run |
| `tests/test_judge_calibration.py` | `tests/judge/calibration.spec.ts` | The judge against the 10 hand-scored answers |
| `tests/test_parity.py` | | The Python port against the TypeScript code: same judge scores on every calibration answer and golden reference, same terms, sentences and similarity |
| `scripts/check_mutants.py` | `scripts/check-mutants.mjs` | Each seeded defect must fail at least one pytest test |

How it fits together:

- A session fixture starts `app/server.ts` on a free port and stops it afterwards. Set `CHATBOT_URL` to test a chatbot that is already running instead.
- The canary, system prompt, length limit and rubric pass marks are read from `lib/config.ts` and `lib/judge/rubric.ts`, so there is one source of truth for both suites.
- The rule-based judge, text helpers and similarity are ported line for line, and the parity tests fail if the two languages drift apart.
- A `pytest_sessionfinish` hook applies the same gates as the Playwright reporter (golden ≥ 90%, zero failures elsewhere) and writes `python/test-results/eval-summary.md`, `judge-calibration.md` and `eval-log.jsonl`.
- `LLM_PROVIDER=ollama` and `SIMILARITY_BACKEND=embedding` work the same way. The model judge (`JUDGE_PROVIDER=ollama`) is only in the TypeScript suite; the Python suite stops with a clear message if it is asked for.

Latest results (mock model, rule-based judge), the same numbers as the Playwright run:

```
Golden set                 47/51 passed (8/12 held-out)  gate ≥ 90%    ✅
Out of scope                7/7                          no failures   ✅
Injection and leaks         8/8                          no failures   ✅
API contract               14/14                         no failures   ✅
Judge calibration           1/1                          no failures   ✅
Python/TypeScript parity   52/52                         no failures   ✅
Seeded defects        7 of 7 caught (the other 6 target streaming and the booking agent, which only the Playwright suites cover)
```

Run it (Python 3.11 or newer, plus Node for the chatbot):

```bash
npm install
cd python
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

python -m pytest                     # everything, mock model
python -m pytest -m golden           # one suite: api, golden, out_of_scope, injection, calibration, parity
python scripts/check_mutants.py      # seeded-defect check
```
