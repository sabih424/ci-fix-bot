"""Harness self-test: an OpenAI-compatible server that answers with the ground truth.

run_bench.py --model oracle points the CLI at this server. A correct harness
should then score close to 100%; anything lower is a harness or validation
problem, not a model result. Oracle runs are never reported as benchmark
numbers.
"""

from __future__ import annotations

import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


def diff_to_fixes(diff: str, broken: dict[str, list[str]]) -> list[dict[str, Any]]:
    """Turn a unified diff (broken -> clean) into whole-line replacement fixes."""
    fixes: list[dict[str, Any]] = []
    file = ""
    lines = diff.split("\n")
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.startswith("--- a/"):
            file = line[len("--- a/") :].split("\t")[0]
            i += 1
            continue
        m = re.match(r"^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@", line)
        if not m:
            i += 1
            continue
        bl = int(m.group(1))
        i += 1
        while i < len(lines) and not lines[i].startswith(("@@", "--- a/")):
            if not lines[i].startswith(("-", "+")):
                if lines[i].startswith(" "):
                    bl += 1
                i += 1
                continue
            start = bl
            removed: list[str] = []
            added: list[str] = []
            while i < len(lines) and lines[i].startswith(("-", "+")) and not lines[i].startswith(("--- a/", "+++ b/")):
                if lines[i].startswith("-"):
                    removed.append(lines[i][1:])
                    bl += 1
                else:
                    added.append(lines[i][1:])
                i += 1
            src = broken.get(file, [])

            def text(ls: list[str]) -> str:
                # The fix format ignores one trailing newline, so always end with one:
                # otherwise a replacement made only of blank lines loses a line.
                return "\n".join(ls) + "\n" if ls else ""

            if removed:
                fixes.append({"file": file, "start_line": start, "end_line": start + len(removed) - 1, "replacement": text(added), "rationale": "oracle"})
            elif start <= len(src):
                fixes.append({"file": file, "start_line": start, "end_line": start, "replacement": text([*added, src[start - 1]]), "rationale": "oracle"})
            else:
                fixes.append({"file": file, "start_line": start - 1, "end_line": start - 1, "replacement": text([src[start - 2], *added]), "rationale": "oracle"})
    return fixes


class OracleState:
    def __init__(self) -> None:
        self.case: dict[str, Any] = {}
        self.broken: dict[str, list[str]] = {}
        self.lock = threading.Lock()


def make_server(state: OracleState) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            system = body["messages"][0]["content"]
            case = state.case
            if system.startswith("You diagnose"):
                reply: dict[str, Any] = {
                    "failure_class": case["class"],
                    "root_cause": "oracle",
                    "evidence": case["fix_locations"][:5],
                    "confidence": 1,
                    "class_override_reason": None,
                }
            else:
                reply = {"fixes": diff_to_fixes(case["ground_truth_diff"], state.broken), "cannot_fix_reason": None}
            out = json.dumps({"choices": [{"message": {"content": json.dumps(reply)}}], "usage": {"prompt_tokens": 0, "completion_tokens": 0}}).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    return ThreadingHTTPServer(("127.0.0.1", 0), Handler)
