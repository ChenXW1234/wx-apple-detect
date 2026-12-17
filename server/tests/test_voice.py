"""Tests for the Windows SAPI voice endpoints (TTS / ASR).

Two layers:

* **hermetic** tests replace ``integrations.voice._run_script`` with a fake SAPI
  writer, so caching, RIFF validation, HTTP contract and every error path are
  covered on any host (including the Low-Integrity sandbox where ``System.Speech``
  itself is blocked);
* **real SAPI** tests synthesize / recognize with the actual zh-CN engine and are
  skipped with an explicit reason when the engine is unavailable (no Chinese
  voice pack, non-Windows host, restricted sandbox). They run for real on the
  normal user context that starts the backend.
"""

from __future__ import annotations

import io
import json
import os
import shutil
import sys
import time
import uuid
import wave
from pathlib import Path

import pytest

SERVER_DIR = Path(__file__).resolve().parents[1]
if str(SERVER_DIR) not in sys.path:
    sys.path.insert(0, str(SERVER_DIR))

from integrations import voice  # noqa: E402


# --------------------------------------------------------------------------- #
# helpers / fixtures
# --------------------------------------------------------------------------- #
def make_wav(seconds: float = 0.2, rate: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * int(rate * seconds))
    return buf.getvalue()


def _arg_value(args: list[str], name: str) -> str | None:
    try:
        return args[args.index(name) + 1]
    except (ValueError, IndexError):
        return None


def fake_run_script(script: str, args: list[str], timeout: float):
    """Deterministic stand-in for scripts/{tts,asr,voice_probe}.ps1."""
    if script == "voice_probe.ps1":
        out = _arg_value(args, "-OutFile")
        payload = {
            "ok": True,
            "voices": [{"name": "Fake Huihui Desktop", "culture": "zh-CN", "enabled": True}],
            "recognizers": [{"name": "Fake zh-CN Recognizer", "culture": "zh-CN"}],
        }
        if out:
            Path(out).write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        return 0, json.dumps(payload), ""

    if script == "tts.ps1":
        out_wav = _arg_value(args, "-OutWav")
        out_status = _arg_value(args, "-OutFile")
        data = make_wav()
        if out_wav:
            Path(out_wav).write_bytes(data)
        status = {"ok": True, "voice": "Fake Huihui Desktop", "rate": 0, "bytes": len(data), "reason": ""}
        if out_status:
            Path(out_status).write_text(json.dumps(status), encoding="utf-8")
        return 0, json.dumps(status), ""

    if script == "asr.ps1":
        out_status = _arg_value(args, "-OutFile")
        hints_path = _arg_value(args, "-HintsFile")
        hints: list[str] = []
        if hints_path and Path(hints_path).is_file():
            hints = json.loads(Path(hints_path).read_text(encoding="utf-8"))
        text = hints[0] if hints else "自由听写的识别结果"
        status = {
            "ok": True,
            "text": text,
            "confidence": 0.88,
            "segments": [{"text": text, "confidence": 0.88}],
            "engine": "sapi-zh-CN",
            "recognizer": "Fake zh-CN Recognizer",
            "mode": "hints" if hints else "dictation",
            "reason": "",
        }
        if out_status:
            Path(out_status).write_text(json.dumps(status, ensure_ascii=False), encoding="utf-8")
        return 0, json.dumps(status, ensure_ascii=False), ""

    return 1, "", f"unknown script {script}"


def fake_caps(tts: bool = True, asr: bool = True, reason: str = "") -> voice.VoiceCapabilities:
    return voice.VoiceCapabilities(
        tts=tts,
        asr=asr,
        tts_voice="Fake Huihui Desktop" if tts else "",
        asr_recognizer="Fake zh-CN Recognizer" if asr else "",
        reason=reason,
    )


@pytest.fixture()
def voice_tmp(monkeypatch):
    """Isolate the TTS cache / voice temp dirs from the real server/.tmp.

    Deliberately not ``tmp_path``: the DSH sandbox ACLs make a stale pytest
    basetemp from another session unreadable, so a fresh per-test directory is
    created with plain ``os.makedirs`` instead.
    """
    base = Path(os.environ.get("APPLE_VOICE_TEST_ROOT", str(SERVER_DIR / ".tmp" / "voice-tests")))
    run_dir = base / f"run-{uuid.uuid4().hex[:12]}"
    run_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("APPLE_TTS_CACHE_DIR", str(run_dir / "tts"))
    monkeypatch.setenv("APPLE_VOICE_TMP_DIR", str(run_dir / "voice"))
    voice.reset_runtime()
    try:
        yield run_dir
    finally:
        voice.reset_runtime()
        shutil.rmtree(run_dir, ignore_errors=True)


@pytest.fixture()
def fake_sapi(monkeypatch):
    """Pretend the zh-CN SAPI engine works and replace the PowerShell scripts."""
    monkeypatch.setattr(voice, "_capabilities", lambda force=False: fake_caps())
    monkeypatch.setattr(voice, "_run_script", fake_run_script)


@pytest.fixture()
def unavailable_sapi(monkeypatch):
    """Pretend the host has no Chinese SAPI voice / recognizer."""
    caps = fake_caps(tts=False, asr=False, reason="no zh-CN SAPI voice installed (test)")
    monkeypatch.setattr(voice, "_capabilities", lambda force=False: caps)


# --------------------------------------------------------------------------- #
# status contract (no SAPI required)
# --------------------------------------------------------------------------- #
def test_voice_status_shape_in_integrations_and_health(client):
    for path in ("/api/integrations", "/api/health"):
        body = client.get(path).json()
        assert "voice" in body, f"{path} must expose voice status"
        status = body["voice"]
        assert status["tts"] in ("ok", "unavailable")
        assert status["asr"] in ("ok", "unavailable")
        assert status["languages"] == ["zh-CN"]
        assert "last_error" in status
        if status["tts"] == "unavailable":
            assert status["last_error"], "unavailable voice must explain why"


def test_voice_status_never_breaks_integrations(client, unavailable_sapi):
    body = client.get("/api/integrations").json()
    assert body["ok"] is True
    assert body["voice"]["tts"] == "unavailable"
    assert body["voice"]["asr"] == "unavailable"
    assert "test" in body["voice"]["last_error"]


def test_index_lists_voice_endpoints(client):
    endpoints = client.get("/").json()["endpoints"]
    assert "/api/tts" in endpoints
    assert "/api/asr" in endpoints


# --------------------------------------------------------------------------- #
# graceful degradation (no SAPI required)
# --------------------------------------------------------------------------- #
def test_tts_unavailable_returns_200_json(client, unavailable_sapi):
    response = client.get("/api/tts", params={"text": "测试语音"})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["reason"]


def test_tts_empty_text_returns_ok_false(client, fake_sapi):
    response = client.get("/api/tts", params={"text": "   "})
    assert response.status_code == 200
    assert response.json()["ok"] is False


def test_tts_missing_text_returns_ok_false(client, fake_sapi):
    response = client.get("/api/tts")
    assert response.status_code == 200
    assert response.json()["ok"] is False


def test_tts_text_too_long_returns_ok_false(client, fake_sapi):
    response = client.get("/api/tts", params={"text": "苹" * 201})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert "long" in body["reason"]


def test_asr_unavailable_returns_200_json(client, unavailable_sapi):
    response = client.post("/api/asr", files={"audio": ("a.wav", make_wav(), "audio/wav")})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["reason"]


def test_asr_empty_audio_returns_ok_false(client, fake_sapi):
    response = client.post("/api/asr", files={"audio": ("a.wav", b"", "audio/wav")})
    assert response.status_code == 200
    assert response.json()["ok"] is False


def test_asr_corrupt_wav_returns_ok_false(client, fake_sapi):
    response = client.post("/api/asr", files={"audio": ("a.wav", b"not a wave file", "audio/wav")})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert "WAVE" in body["reason"] or "RIFF" in body["reason"]


def test_asr_too_large_returns_ok_false(client, fake_sapi):
    big = make_wav() + b"\x00" * (voice.MAX_AUDIO_BYTES + 1)
    response = client.post("/api/asr", files={"audio": ("big.wav", big, "audio/wav")})
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert "large" in body["reason"]


def test_tts_runner_crash_never_500(client, fake_sapi, monkeypatch):
    def boom(script, args, timeout):
        raise RuntimeError("simulated script crash")

    monkeypatch.setattr(voice, "_run_script", boom)
    response = client.get("/api/tts", params={"text": "崩溃测试"})
    assert response.status_code == 200
    assert response.json()["ok"] is False


def test_asr_runner_crash_never_500(client, fake_sapi, monkeypatch):
    def boom(script, args, timeout):
        raise RuntimeError("simulated script crash")

    monkeypatch.setattr(voice, "_run_script", boom)
    response = client.post("/api/asr", files={"audio": ("a.wav", make_wav(), "audio/wav")})
    assert response.status_code == 200
    assert response.json()["ok"] is False


# --------------------------------------------------------------------------- #
# caching / contract with a fake SAPI engine (no real speech required)
# --------------------------------------------------------------------------- #
def test_tts_wav_and_cache_headers(client, voice_tmp, fake_sapi):
    params = {"text": "本次巡检一共检出苹果 34 个"}
    first = client.get("/api/tts", params=params)
    assert first.status_code == 200
    assert first.headers["content-type"].startswith("audio/wav")
    assert first.headers["x-tts-cache"] == "miss"
    assert first.content[:4] == b"RIFF" and first.content[8:12] == b"WAVE"
    assert len(first.content) > 1024
    assert int(first.headers["content-length"]) == len(first.content)

    second = client.get("/api/tts", params=params)
    assert second.status_code == 200
    assert second.headers["x-tts-cache"] == "hit"
    assert second.content == first.content
    cached = list((voice_tmp / "tts").glob("*.wav"))
    assert len(cached) == 1


def test_tts_rate_changes_cache_key(client, voice_tmp, fake_sapi):
    client.get("/api/tts", params={"text": "播报语速", "rate": 0})
    assert client.get("/api/tts", params={"text": "播报语速", "rate": 0}).headers["x-tts-cache"] == "hit"
    other = client.get("/api/tts", params={"text": "播报语速", "rate": 2})
    assert other.headers["x-tts-cache"] == "miss"
    assert len(list((voice_tmp / "tts").glob("*.wav"))) == 2


def test_tts_rate_is_clamped(client, voice_tmp, fake_sapi):
    assert voice.clamp_rate(99) == voice.RATE_MAX
    assert voice.clamp_rate(-99) == voice.RATE_MIN
    assert voice.clamp_rate("2") == 2
    assert voice.clamp_rate("abc") == 0


def test_tts_corrupt_cache_entry_is_regenerated(client, voice_tmp, fake_sapi):
    text = "缓存损坏"
    key = voice.cache_key(text, 0)
    cache = voice_tmp / "tts"
    cache.mkdir(parents=True, exist_ok=True)
    (cache / f"{key}.wav").write_bytes(b"RIFFgarbage-not-a-wave")
    response = client.get("/api/tts", params={"text": text})
    assert response.status_code == 200
    assert response.headers["x-tts-cache"] == "miss"
    assert response.content[8:12] == b"WAVE"


def test_asr_success_contract_and_hints(client, voice_tmp, fake_sapi):
    hints = ["这周能不能摘", "现在卖还是再等等", "附近收购点"]
    response = client.post(
        "/api/asr",
        files={"audio": ("a.wav", make_wav(), "audio/wav")},
        data={"hints": json.dumps(hints, ensure_ascii=False)},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["text"] == hints[0]
    assert 0.0 <= body["confidence"] <= 1.0
    assert body["engine"] == "sapi-zh-CN"
    assert set(body) == {"ok", "text", "confidence", "engine"}


def test_asr_tolerates_non_json_hints(client, voice_tmp, fake_sapi):
    response = client.post(
        "/api/asr",
        files={"audio": ("a.wav", make_wav(), "audio/wav")},
        data={"hints": "这不是 JSON 数组"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["text"]


def test_normalize_hints():
    assert voice.normalize_hints(None) == []
    assert voice.normalize_hints("") == []
    assert voice.normalize_hints('["a","b","a"]') == ["a", "b"]
    assert voice.normalize_hints(["a", 3, " b "]) == ["a", "b"]
    assert voice.normalize_hints("附近收购点") == ["附近收购点"]
    long_hint = "苹" * 100
    assert voice.normalize_hints([long_hint]) == []
    assert len(voice.normalize_hints([f"问题{i}" for i in range(50)])) == voice.MAX_HINTS


# --------------------------------------------------------------------------- #
# real SAPI engine (skipped on hosts / contexts where System.Speech is blocked)
# --------------------------------------------------------------------------- #
def _require(caps: dict, key: str) -> str:
    if caps.get(key) != "ok":
        pytest.skip(f"Windows SAPI zh-CN {key} unavailable here: {caps.get('last_error') or caps}")
    return str(caps.get(key))


def test_real_tts_wav_and_cache(client):
    caps = voice.availability(force=True)
    _require(caps, "tts")
    params = {"text": "这是一次真实的语音播报测试"}
    first = client.get("/api/tts", params=params)
    assert first.status_code == 200, first.text
    assert first.headers["content-type"].startswith("audio/wav")
    assert first.content[:4] == b"RIFF" and first.content[8:12] == b"WAVE"
    assert len(first.content) > 20_000
    assert first.headers["x-tts-cache"] in ("hit", "miss")
    second = client.get("/api/tts", params=params)
    assert second.headers["x-tts-cache"] == "hit"
    assert second.content == first.content


def test_real_asr_roundtrip_with_hints(client):
    caps = voice.availability(force=True)
    _require(caps, "asr")
    tts = client.get("/api/tts", params={"text": "这周能不能摘"})
    assert tts.status_code == 200 and tts.content[:4] == b"RIFF", tts.text
    hints = ["这周能不能摘", "现在卖还是再等等", "附近收购点", "预估产量多少", "生成巡检简报"]
    response = client.post(
        "/api/asr",
        files={"audio": ("speech.wav", tts.content, "audio/wav")},
        data={"hints": json.dumps(hints, ensure_ascii=False)},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True, body
    assert body["text"].strip(), "recognizer returned empty text"
    assert body["engine"] == "sapi-zh-CN"
    print(f"[real ASR] recognized={body['text']!r} confidence={body['confidence']}")


def test_real_tts_latency_reasonable(client):
    caps = voice.availability(force=True)
    _require(caps, "tts")
    started = time.perf_counter()
    voice.synthesize("语音播报延迟测试", rate=0)
    elapsed_ms = (time.perf_counter() - started) * 1000
    assert elapsed_ms < voice.DEFAULT_TTS_TIMEOUT * 1000
    print(f"[real TTS] cold/cached synthesis took {elapsed_ms:.0f} ms")
