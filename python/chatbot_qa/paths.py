from pathlib import Path

PYTHON_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = PYTHON_DIR.parent
DATASETS_DIR = REPO_ROOT / "datasets"
KNOWLEDGE_DIR = REPO_ROOT / "app" / "knowledge"
RESULTS_DIR = PYTHON_DIR / "test-results"
