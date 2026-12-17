"""Shared pytest fixtures for the backend test suite.

* makes ``server/`` and ``server/tests/`` importable regardless of the cwd;
* provides the session-scoped FastAPI ``client`` (real models, in-process, never
  binds port 8787);
* isolates the weather/geo/POI tests from the real ``server/.env`` keys and from
  the network: ``fake_env`` points ``APPLE_ENV_FILE`` at a missing file and sets
  dummy keys, ``upstream`` monkeypatches ``integrations.http.get_json``.
"""

from __future__ import annotations

import sys
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
SERVER_DIR = TESTS_DIR.parent
# A path that never exists: forces Settings to fall back to monkeypatched env
# vars only (the real server/.env keys are never used by these tests).
MISSING_ENV_FILE = str(TESTS_DIR / "missing-test.env")
for path in (str(SERVER_DIR), str(TESTS_DIR)):
    if path not in sys.path:
        sys.path.insert(0, path)

import pytest  # noqa: E402

from integrations import http, service  # noqa: E402

import fake_upstream  # noqa: E402


@pytest.fixture(scope="session")
def client():
    """FastAPI TestClient with lifespan (loads the real inference models once)."""
    from fastapi.testclient import TestClient

    from app import app

    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def fake_env(monkeypatch):
    """Deterministic integration env: dummy keys, no real ``server/.env`` values."""
    monkeypatch.setenv("APPLE_ENV_FILE", MISSING_ENV_FILE)
    monkeypatch.setenv("QWEATHER_KEY", "test-qweather-key-not-real")
    monkeypatch.setenv("QWEATHER_HOST", "devapi.qweather.com")
    monkeypatch.setenv("QWEATHER_GEO_HOST", "geoapi.qweather.com")
    monkeypatch.setenv("AMAP_KEY", "test-amap-key-not-real")
    monkeypatch.setenv("AMAP_HOST", "restapi.amap.com")
    monkeypatch.setenv("HTTP_TIMEOUT", "8")
    service.reset_runtime()
    yield
    service.reset_runtime()


@pytest.fixture()
def upstream(monkeypatch):
    """Replace the real HTTP transport with :class:`fake_upstream.FakeUpstream`."""
    fake = fake_upstream.FakeUpstream()
    monkeypatch.setattr(http, "get_json", fake)
    yield fake
