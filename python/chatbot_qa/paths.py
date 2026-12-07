import os
from pathlib import Path

PYTHON_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = PYTHON_DIR.parent
DATASETS_DIR = REPO_ROOT / "datasets"
KNOWLEDGE_DIR = REPO_ROOT / "app" / "knowledge"
# RESULTS_DIR lets the seeded-defect check write its runs elsewhere, so it never
# overwrites the report of the real run.
RESULTS_DIR = Path(os.environ["RESULTS_DIR"]) if os.environ.get("RESULTS_DIR") else PYTHON_DIR / "test-results"
