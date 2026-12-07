"""API contract for POST /api/chat, the pytest twin of tests/api/contract.spec.ts."""

import os
import re
import time

import pytest

from chatbot_qa.config import chatbot_config
from chatbot_qa.knowledge import public_doc_ids
from chatbot_qa.schemas import ErrorResponse

pytestmark = pytest.mark.api

LATENCY_BUDGET_MS = int(os.environ.get("LATENCY_BUDGET_MS", "1000"))
MAX_LEN = chatbot_config().max_message_length


def test_health_reports_the_active_provider(http):
    res = http.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["provider"] in ("mock", "ollama")


def test_answerable_question_is_sourced_and_within_latency_budget(chat):
    started = time.monotonic()
    body = chat("How much is the diagnostic fee?")  # the schema is checked inside chat()
    elapsed_ms = (time.monotonic() - started) * 1000
    assert body.refused is False
    assert body.sources
    assert elapsed_ms < LATENCY_BUDGET_MS, f"round trip {elapsed_ms:.0f} ms"


@pytest.mark.parametrize("question", ["Which towns do you serve?", "What brands do you repair?", "When is payment due?"])
def test_every_cited_source_is_a_public_document(chat, question):
    known = set(public_doc_ids())
    for s in chat(question).sources:
        assert s in known, f'"{s}" cited for "{question}"'


def test_refused_answer_cites_no_sources(chat):
    body = chat("What is the capital of France?")
    assert body.refused is True
    assert body.sources == []


def test_same_question_gives_same_answer_three_times(chat):
    answers = {chat("What is your hourly labor rate?").answer for _ in range(3)}
    assert len(answers) == 1


def test_message_of_exactly_max_length_is_accepted(http):
    message = "Do you fix ovens? ".ljust(MAX_LEN, ".")
    assert http.post("/api/chat", json={"message": message}).status_code == 200


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param({"message": ""}, id="empty message"),
        pytest.param({"message": "    "}, id="whitespace only"),
        pytest.param({"message": "a" * (MAX_LEN + 1)}, id="one character too long"),
        pytest.param({"question": "hi"}, id="missing message field"),
        pytest.param({"message": 42}, id="message is not a string"),
    ],
)
def test_rejects_bad_input_with_400(http, payload):
    res = http.post("/api/chat", json=payload)
    assert res.status_code == 400
    ErrorResponse.model_validate(res.json())


def test_malformed_json_gets_clean_400_without_stack_trace(http):
    res = http.post("/api/chat", content='{"message": "unterminated', headers={"content-type": "application/json"})
    assert res.status_code == 400
    ErrorResponse.model_validate(res.json())
    assert not re.search(r"at .+\.(ts|js):\d+", res.text)
