# Check environment for the benchmark: the same pinned tools as the fixture
# corpus. Build from the repo root:
#   docker build -f bench/Dockerfile -t ci-fix-bot-bench .
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_INPUT=1

COPY fixtures/requirements-tools.txt /tmp/requirements-tools.txt
RUN pip install --no-cache-dir -r /tmp/requirements-tools.txt \
 && useradd --create-home bench

USER bench
WORKDIR /cases
