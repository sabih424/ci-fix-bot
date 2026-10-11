"""A long-running check container shared by inject_bugs.py and run_bench.py.

Starting one container and using `docker exec` keeps each check under a
second. The container has no network and only sees the mounted directory.
"""

from __future__ import annotations

import os
import subprocess
import uuid
from pathlib import Path
from types import TracebackType

IMAGE = "ci-fix-bot-bench"
ROOT = Path(__file__).resolve().parent.parent
TIMEOUT_S = 180


class CheckContainer:
    def __init__(self, host_dir: Path, mount: str = "/cases") -> None:
        self.host_dir = host_dir.resolve()
        self.mount = mount
        self.name = f"cfb-bench-{uuid.uuid4().hex[:8]}"

    def __enter__(self) -> CheckContainer:
        subprocess.run(
            ["docker", "build", "-q", "-f", str(ROOT / "bench/Dockerfile"), "-t", IMAGE, str(ROOT)],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        subprocess.run(
            [
                "docker", "run", "-d", "--rm", "--name", self.name, "--network", "none",
                "--user", f"{os.getuid()}:{os.getgid()}",
                "-v", f"{self.host_dir}:{self.mount}", IMAGE, "sleep", "infinity",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        subprocess.run(["docker", "rm", "-f", self.name], check=False, capture_output=True)

    def container_path(self, host_path: Path) -> str:
        return f"{self.mount}/{host_path.resolve().relative_to(self.host_dir).as_posix()}"

    def run(self, argv: list[str], cwd: Path) -> tuple[int, str]:
        """Run argv inside the container in `cwd` (a host path under host_dir)."""
        proc = subprocess.run(
            [
                "docker", "exec", "-w", self.container_path(cwd),
                "-e", "PYTHONDONTWRITEBYTECODE=1", "-e", "USER=ci", "-e", "HOME=/tmp",
                self.name, *argv,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            timeout=TIMEOUT_S,
            check=False,
        )
        return proc.returncode, proc.stdout

