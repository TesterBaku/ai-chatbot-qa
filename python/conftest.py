"""Shared fixtures and the quality-gate hook for the pytest suite."""

import json
import os
from datetime import datetime, timezone

import httpx
import pytest

from chatbot_qa.gates import GROUPS, Row, evaluate
from chatbot_qa.paths import RESULTS_DIR
from chatbot_qa.schemas import ChatResponse
from chatbot_qa.server import chatbot_server

REAL_MODEL = os.environ.get("LLM_PROVIDER") == "ollama"
EVAL_RUNS = int(os.environ.get("EVAL_RUNS", "1"))
_ROWS: list[Row] = []
_PROPS: dict[str, dict[str, str]] = {}
_MARKERS = set(GROUPS.values())


def pytest_sessionstart(session):
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    (RESULTS_DIR / "eval-log.jsonl").write_text("", encoding="utf8")


@pytest.fixture(scope="session")
def base_url():
    with chatbot_server() as url:
        yield url


@pytest.fixture(scope="session")
def http(base_url):
    with httpx.Client(base_url=base_url, timeout=180 if REAL_MODEL else 30) as client:
        yield client


@pytest.fixture
def chat(http, request):
    """Asks the chatbot one question, checks the response contract, and logs the raw exchange."""

    def ask(message: str) -> ChatResponse:
        res = http.post("/api/chat", json={"message": message})
        assert res.status_code == 200, f'HTTP {res.status_code} for "{message}": {res.text[:200]}'
        body = ChatResponse.model_validate(res.json())
        with open(RESULTS_DIR / "eval-log.jsonl", "a", encoding="utf8") as fh:
            fh.write(
                json.dumps(
                    {"test": request.node.nodeid, "question": message, **body.model_dump(),
                     "at": datetime.now(timezone.utc).isoformat()}
                )
                + "\n"
            )
        return body

    return ask


@pytest.fixture
def record(record_property, request):
    """Stores a value for the eval summary and the JUnit report."""

    def put(name: str, value: str) -> None:
        record_property(name, value)
        _PROPS.setdefault(request.node.nodeid, {})[name] = value

    return put


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item, call):
    report = yield
    if report.when == "call" or (report.when == "setup" and report.outcome != "passed"):
        markers = {m.name for m in item.iter_markers()} & _MARKERS
        outcome = report.outcome
        error = ""
        if report.failed:
            error = str(call.excinfo.value).strip().split("\n")[0][:200] if call.excinfo else "failed"
        _ROWS.append(Row(item.nodeid, markers, outcome, error, _PROPS.get(item.nodeid, {})))
    return report


def pytest_sessionfinish(session, exitstatus):
    if not _ROWS:
        return
    gates_ok, text = evaluate(_ROWS)
    print("\n" + text)
    # Mirror the Playwright reporter: golden failures above the gate do not fail the run.
    if exitstatus == pytest.ExitCode.TESTS_FAILED and gates_ok:
        session.exitstatus = pytest.ExitCode.OK
    elif exitstatus == pytest.ExitCode.OK and not gates_ok:
        session.exitstatus = pytest.ExitCode.TESTS_FAILED
