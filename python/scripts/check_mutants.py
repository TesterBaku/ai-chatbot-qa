"""Tests the tests: runs the pytest suite against each seeded defect (CHATBOT_FAULT)
and checks that every defect makes at least one test fail. The pytest twin of
scripts/check-mutants.mjs.

Usage (from the python/ folder): python scripts/check_mutants.py
"""

import os
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from chatbot_qa.config import PYTHON_COVERED_FAULTS, declared_faults  # noqa: E402

PYTHON_DIR = Path(__file__).resolve().parent.parent


def failing_tests(fault: str) -> list[str]:
    with tempfile.TemporaryDirectory() as tmp:
        junit = Path(tmp) / "junit.xml"
        env = {k: v for k, v in os.environ.items() if k != "CHATBOT_URL"}  # always a fresh server
        env.update(CHATBOT_FAULT=fault, GITHUB_STEP_SUMMARY="")
        subprocess.run(
            [sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", "-m", "not parity and not calibration",
             f"--junitxml={junit}"],
            cwd=PYTHON_DIR, env=env, capture_output=True, text=True, check=False,
        )
        if not junit.exists():
            raise SystemExit(f"No report for {fault}; pytest did not run.")
        root = ET.parse(junit).getroot()
        return [
            tc.get("name", "?")
            for tc in root.iter("testcase")
            if tc.find("failure") is not None or tc.find("error") is not None
        ]


def main() -> int:
    missed = 0
    print("\nSeeded defects (mutation check, pytest)\n")
    for fault, meaning in PYTHON_COVERED_FAULTS.items():
        failed = failing_tests(fault)
        missed += not failed
        print(f"{'CAUGHT ' if failed else 'MISSED '} {fault:<17} {meaning}")
        shown = " | ".join(failed[:4]) + (" | ..." if len(failed) > 4 else "")
        print(f"         {len(failed)} failing test(s){': ' + shown if failed else ''}")
    others = [f for f in declared_faults() if f != "none" and f not in PYTHON_COVERED_FAULTS]
    if others:
        print(f"\nNot targeted by the pytest suite (covered by the Playwright suites): {', '.join(others)}")
    print(f"\n{len(PYTHON_COVERED_FAULTS) - missed} of {len(PYTHON_COVERED_FAULTS)} seeded defects caught.")
    return 1 if missed else 0


if __name__ == "__main__":
    sys.exit(main())
