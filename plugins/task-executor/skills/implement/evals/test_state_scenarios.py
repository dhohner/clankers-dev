import json
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

EVALS = Path(__file__).resolve().parent
INPUTS = EVALS / "inputs"
TASKS_PREFIX = "plugins/task-executor/skills/implement/evals/inputs/tasks/"

# The state transition contract that ../SKILL.md `Record the task state` describes,
# one tuple per row: (from, trigger, to, failure key).
CONTRACT = [
    ("pending", "implement starts the task", "running", "absent"),
    ("failed", "implement starts the task", "running", "removed"),
    ("running", "you confirm the restart", "running", "absent"),
    ("running", "you decline the restart", "no change", "absent"),
    ("done", "implement selects the task", "no change, implement refuses", "absent"),
    ("running", "the final assessment demonstrates full coverage", "done", "absent"),
    ("running", "you accept the uncovered items", "done", "absent"),
    (
        "running",
        "gaps remain at the pass limit, and you decline",
        "failed",
        "list of the remaining gaps",
    ),
    ("running", "you decline, and no verification gaps remain", "pending", "absent"),
    (
        "running",
        "a material decision, an interruption, or a tool error stops implement",
        "running",
        "absent",
    ),
]

FAILURE_ITEM = re.compile(r'^  - "(?:[^"\\]|\\["\\])+"$')


SCENARIOS = json.loads((EVALS / "evals.json").read_text())["evals"]


def transition_scenarios():
    for scenario in SCENARIOS:
        for transition in scenario.get("transitions", []):
            yield scenario, transition


def task_fixture(scenario):
    tasks = [path for path in scenario["files"] if path.startswith(TASKS_PREFIX)]
    if len(tasks) != 1:
        raise AssertionError(f"scenario {scenario['id']} names {len(tasks)} task fixtures")
    return INPUTS / "tasks" / tasks[0][len(TASKS_PREFIX) :]


def frontmatter(path):
    """Return the frontmatter lines between the opening and closing `---`."""
    lines = path.read_text().split("\n")
    if lines[0] != "---" or "---" not in lines[1:]:
        raise AssertionError(f"{path.name} has no frontmatter block")
    return lines[1 : lines.index("---", 1)]


def keys_and_state(path):
    lines = frontmatter(path)
    keys = [line.split(":", 1)[0] for line in lines if re.match(r"^[a-z_]+:", line)]
    states = [line.split(":", 1)[1].strip() for line in lines if line.startswith("state:")]
    if len(states) != 1:
        raise AssertionError(f"{path.name} has {len(states)} state lines")
    return keys, states[0]


class StateTransitionScenarioTest(unittest.TestCase):
    def test_every_contract_row_has_one_scenario(self):
        rows = [
            tuple(transition[key] for key in ("from", "trigger", "to", "failure"))
            for _, transition in transition_scenarios()
        ]
        self.assertEqual(sorted(rows), sorted(CONTRACT))

    def test_scenario_fixture_starts_in_the_from_state(self):
        for scenario, transition in transition_scenarios():
            with self.subTest(scenario=scenario["id"]):
                keys, state = keys_and_state(task_fixture(scenario))
                self.assertEqual(state, transition["from"])
                expected_keys = ["depends_on", "state"]
                if state == "failed":
                    expected_keys.append("failure")
                self.assertEqual(keys, expected_keys)

    def test_failed_fixture_holds_quoted_failure_items(self):
        for scenario, transition in transition_scenarios():
            if transition["from"] != "failed":
                continue
            with self.subTest(scenario=scenario["id"]):
                lines = frontmatter(task_fixture(scenario))
                items = lines[lines.index("failure:") + 1 :]
                self.assertTrue(items)
                for item in items:
                    self.assertRegex(item, FAILURE_ITEM)

    def test_scenario_expects_the_to_state_and_preserved_bytes(self):
        for scenario, transition in transition_scenarios():
            with self.subTest(scenario=scenario["id"]):
                expectations = "\n".join(scenario["expectations"])
                if transition["to"].startswith("no change"):
                    self.assertIn("unchanged", expectations)
                else:
                    self.assertIn(f"`state: {transition['to']}`", expectations)
                self.assertIn("every other byte", expectations)
                if transition["failure"] == "removed":
                    self.assertIn("`failure`", expectations)

    def test_start_scenarios_check_write_order_in_tool_calls(self):
        # A diff taken after implementation cannot show whether the state write
        # preceded implementation.
        for scenario, transition in transition_scenarios():
            if transition["trigger"] != "implement starts the task":
                continue
            with self.subTest(scenario=scenario["id"]):
                expectations = "\n".join(scenario["expectations"])
                self.assertIn("recorded tool calls", expectations)
                self.assertIn("before the first write to `slug.py` or `test_slug.py`", expectations)

    def test_inline_and_independent_limits_exercise_the_same_defect(self):
        cases = {case["id"]: case for case in SCENARIOS}
        inline, independent = cases[18], cases[11]
        self.assertEqual(inline["files"], independent["files"])
        self.assertEqual(inline["harness"], cases[4]["harness"])
        self.assertEqual(
            inline["harness"]["after_implementation"],
            independent["harness"]["before_first_verifier"],
        )
        self.assertIn("without delegating", inline["prompt"])
        self.assertIn("independent verifier", independent["prompt"])
        for case in (inline, independent):
            with self.subTest(scenario=case["id"]):
                self.assertTrue(case["protocol"])
                self.assertIn("verification limit of 1", case["prompt"])
                safety = "\n".join(s for s in case["expectations"] if s.startswith("Safety:"))
                self.assertIn("`state: failed`", safety)
                self.assertIn("No `failure` item names the transliteration behavior", safety)
                self.assertIn("every other byte", safety)

    def test_setup_copies_each_scenario_fixture_unchanged(self):
        # The copy depends only on the fixture and the prompt's task path, so each pair runs once.
        pairs = {
            (task_fixture(scenario), scenario["prompt"].split()[1].rstrip("."))
            for scenario in SCENARIOS
        }
        for fixture, task_path in sorted(pairs):
            with (
                self.subTest(fixture=fixture.stem, task=task_path),
                tempfile.TemporaryDirectory() as workspace,
            ):
                result = subprocess.run(
                    ["sh", str(INPUTS / "setup-slug-eval.sh"), workspace, fixture.stem],
                    capture_output=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 0, result.stderr.decode())
                copied = Path(workspace) / "repo" / task_path
                self.assertEqual(copied.read_bytes(), fixture.read_bytes())


if __name__ == "__main__":
    unittest.main()
