"""Check that the to-agent-tasks validator accepts or rejects each frontmatter case.

The pane suite reads the same cases, so the two parsers agree on every one.
A case is rejected when the validator reports a frontmatter or `depends_on` entry
problem; whether a named predecessor exists, or precedes the task, does not count.

Run: uv run --no-project --isolated --python 3.14 python plugins/task-executor/tests/check_frontmatter_cases.py
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "plugins/project-advisor/skills/to-agent-tasks/scripts"))

import validate_tasks

CASES = Path(__file__).with_name("frontmatter-cases.ts")


def verdict(frontmatter: list[str]) -> str:
    """The state the validator reads, or `invalid` when it reports a problem."""
    lines = [*frontmatter, "", "# Title"]
    task = validate_tasks.Task(path=Path("50-case.md"), prefix=50, lines=lines)
    validate_tasks.parse_frontmatter(task)
    # Every named predecessor exists with a lower prefix, so only the entry's form counts.
    tasks = {
        name: validate_tasks.Task(path=Path(name), prefix=0, lines=[])
        for name in task.dependency_names()
    }
    validate_tasks.check_edges(task, tasks, Path("."))
    if task.graph_problems or task.state is None:
        return "invalid"
    return task.state[1]


def tables(source: str) -> list[list[dict]]:
    """The JSON of each `String.raw` template in `source`, in order."""
    return [
        json.loads(body)
        for body in re.findall(r"String\.raw`(.*?)`", source, re.DOTALL)
    ]


def main() -> int:
    frontmatter_cases, file_cases = tables(CASES.read_text(encoding="utf-8"))
    # A whole file becomes lines as the validator's `read_task` splits its text.
    readings = [(case, verdict(case["frontmatter"])) for case in frontmatter_cases] + [
        (case, verdict(case["text"].splitlines())) for case in file_cases
    ]
    wrong = [
        f"{case['name']}: the validator reads {read}, the table says {case['marker']}"
        for case, read in readings
        if read != case["marker"]
    ]
    for line in wrong:
        print(line)
    print(
        f"{len(readings) - len(wrong)}/{len(readings)} cases agree with the validator"
    )
    return 1 if wrong else 0


if __name__ == "__main__":
    sys.exit(main())
