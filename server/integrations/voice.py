"""Chinese speech (TTS / ASR) via Windows SAPI -- key-free, local only.

Architecture (``docs/ELDERLY_VOICE.md`` §1):

* TTS: ``scripts/tts.ps1`` drives ``System.Speech.Synthesis`` with the installed
  zh-CN voice (Microsoft Huihui Desktop), writing a RIFF/WAVE file.
* ASR: ``scripts/asr.ps1`` drives ``System.Speech.Recognition`` with the zh-CN
  recognizer; ``hints`` become a restricted ``Choices`` grammar and free
  dictation is the documented fallback.

Both are invoked as ``powershell.exe -NoProfile -ExecutionPolicy Bypass -File``
subprocesses.  Text / hints / audio always travel through files on the command
line only as UTF-8 paths -- Chinese text with quotes or spaces is never parsed as
an argument, which also avoids the OEM console code page.

The module degrades instead of raising: every failure becomes
``{"ok": false, "reason": ...}`` so the mini program can silently fall back to
text.  Availability is probed once per process (``scripts/voice_probe.ps1``) and
cached, because SAPI needs a normal interactive user context (a Low-Integrity
sandbox / non-Windows host reports ``unavailable``).

TTS WAVs are cached as ``server/.tmp/tts/<sha1>.wav`` (text + rate), so the
second request for the same sentence is a file read.
"""

from __future__ import annotations

import hashlib
import io
import json
import logging
import os
import shutil
import subprocess
import threading
import time
import wave
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

SERVER_DIR = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = SERVER_DIR / "scripts"

ENGINE = "sapi-zh-CN"
LANGUAGES = ["zh-CN"]

MAX_TEXT_CHARS = 200
MAX_AUDIO_BYTES = 2 * 1024 * 1024  # 2 MB (~up to 15 s of 16 kHz mono PCM)
MAX_HINTS = 20
MAX_HINT_CHARS = 60
RATE_MIN, RATE_MAX = -3, 3

DEFAULT_TTS_TIMEOUT = 20.0
DEFAULT_ASR_TIMEOUT = 25.0
DEFAULT_PROBE_TIMEOUT = 20.0

log = logging.getLogger("apple.backend.voice")

_lock = threading.RLock()
_caps: "VoiceCapabilities | None" = None
_last_error: str | None = None


@dataclass
class VoiceCapabilities:
    tts: bool = False
    asr: bool = False
    tts_voice: str = ""
    asr_recognizer: str = ""
    reason: str = ""
    probed_at: float = field(default_factory=time.time)

    def as_health(self) -> dict[str, Any]:
        """Contract-shaped status for ``/api/integrations`` and ``/api/health``."""
        healthy = self.tts and self.asr
        return {
            "tts": "ok" if self.tts else "unavailable",
            "asr": "ok" if self.asr else "unavailable",
            "languages": list(LANGUAGES),
            "last_error": _last_error or (None if healthy else (self.reason or None)),
            "tts_voice": self.tts_voice or None,
            "asr_recognizer": self.asr_recognizer or None,
        }


# --------------------------------------------------------------------------- #
# configuration helpers (env is read lazily so tests can monkeypatch it)
# --------------------------------------------------------------------------- #
def _powershell() -> str:
    return os.environ.get("APPLE_POWERSHELL", "powershell.exe")


def _cache_dir() -> Path:
    override = os.environ.get("APPLE_TTS_CACHE_DIR")
    return Path(override) if override else SERVER_DIR / ".tmp" / "tts"


def _tmp_dir() -> Path:
    override = os.environ.get("APPLE_VOICE_TMP_DIR")
    return Path(override) if override else SERVER_DIR / ".tmp" / "voice"


def _timeout(name: str, default: float) -> float:
    try:
        return float(os.environ.get(f"APPLE_{name}_TIMEOUT", default))
    except (TypeError, ValueError):
        return default


def _voice_disabled() -> bool:
    return os.environ.get("APPLE_VOICE_ENABLED", "1").strip().lower() in ("0", "false", "no", "off")


# --------------------------------------------------------------------------- #
# subprocess plumbing (indirection is monkeypatched by the tests)
# --------------------------------------------------------------------------- #
def _run_script(script: str, args: list[str], timeout: float) -> tuple[int, str, str]:
    """Run a bundled PowerShell script; returns ``(returncode, stdout, stderr)``."""
    cmd = [
        _powershell(),
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        str(SCRIPTS_DIR / script),
        *args,
    ]
    kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
        "timeout": timeout,
        "cwd": str(SERVER_DIR),
    }
    if os.name == "nt":
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    try:
        completed = subprocess.run(cmd, **kwargs)  # noqa: S603 - fixed script + file paths only
        return completed.returncode, completed.stdout or "", completed.stderr or ""
    except subprocess.TimeoutExpired:
        return 124, "", f"timeout after {timeout:.0f}s"
    except FileNotFoundError:
        return 127, "", f"powershell not found: {_powershell()}"
    except OSError as exc:  # pragma: no cover - platform specific
        return 126, "", f"cannot start powershell: {exc}"


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _is_riff_wave_bytes(data: bytes) -> bool:
    return len(data) >= 12 and data[0:4] == b"RIFF" and data[8:12] == b"WAVE"


def _is_riff_wave_file(path: Path) -> bool:
    try:
        if not path.is_file() or path.stat().st_size < 1024:
            return False
        with path.open("rb") as fh:
            head = fh.read(12)
        return len(head) == 12 and head[0:4] == b"RIFF" and head[8:12] == b"WAVE"
    except OSError:
        return False


# --------------------------------------------------------------------------- #
# availability probe
# --------------------------------------------------------------------------- #
def _silence_wav(seconds: float = 0.3, rate: int = 16000) -> bytes:
    """Tiny valid PCM WAV used only to smoke-test the recognizer engine."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * int(rate * seconds))
    return buf.getvalue()


def _smoke_tts() -> tuple[bool, str]:
    """Synthesize a tiny phrase; enumeration alone can succeed while the engine
    is unusable (e.g. a Low-Integrity sandbox rejects voice tokens)."""
    tmp = _tmp_dir()
    stamp = f"probe_{os.getpid()}_{int(time.time() * 1000)}"
    text_file = tmp / f"{stamp}.txt"
    wav_file = tmp / f"{stamp}.wav"
    status_file = tmp / f"{stamp}.json"
    try:
        tmp.mkdir(parents=True, exist_ok=True)
        text_file.write_text("测试", encoding="utf-8")
        rc, stdout, stderr = _run_script(
            "tts.ps1",
            ["-TextFile", str(text_file), "-OutWav", str(wav_file), "-Rate", "0", "-OutFile", str(status_file)],
            _timeout("VOICE_PROBE_TTS", DEFAULT_PROBE_TIMEOUT),
        )
        status = _read_json(status_file) or {}
        if rc == 0 and status.get("ok") and _is_riff_wave_file(wav_file):
            return True, ""
        reason = str(status.get("reason") or stderr or stdout or f"tts smoke test failed (rc={rc})").strip()
        return False, reason[:240]
    finally:
        for path in (text_file, wav_file, status_file):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass


def _smoke_asr() -> tuple[bool, str]:
    """Construct the recognizer and try one silence clip.

    ``asr.ps1`` exits 0 both for a real result and for a valid "no speech
    recognized"; any engine/security failure exits 1, which is what makes this a
    reliable capability check.
    """
    tmp = _tmp_dir()
    stamp = f"probe_asr_{os.getpid()}_{int(time.time() * 1000)}"
    wav_file = tmp / f"{stamp}.wav"
    status_file = tmp / f"{stamp}.json"
    try:
        tmp.mkdir(parents=True, exist_ok=True)
        wav_file.write_bytes(_silence_wav())
        rc, stdout, stderr = _run_script(
            "asr.ps1",
            ["-WavFile", str(wav_file), "-OutFile", str(status_file)],
            _timeout("VOICE_PROBE_ASR", DEFAULT_PROBE_TIMEOUT),
        )
        if rc == 0:
            return True, ""
        status = _read_json(status_file) or {}
        reason = str(status.get("reason") or stderr or stdout or f"asr smoke test failed (rc={rc})").strip()
        return False, reason[:240]
    finally:
        for path in (wav_file, status_file):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass


def _probe() -> VoiceCapabilities:
    """Enumerate + smoke-test SAPI voices / recognizers once (cached per process)."""
    if _voice_disabled():
        return VoiceCapabilities(reason="voice disabled via APPLE_VOICE_ENABLED=0")
    if os.name != "nt":
        return VoiceCapabilities(reason="Windows SAPI is only available on Windows")

    out = _tmp_dir() / f"probe_{os.getpid()}_{int(time.time() * 1000)}.json"
    try:
        out.parent.mkdir(parents=True, exist_ok=True)
        rc, stdout, stderr = _run_script(
            "voice_probe.ps1", ["-OutFile", str(out)], _timeout("VOICE_PROBE", DEFAULT_PROBE_TIMEOUT)
        )
        payload = _read_json(out)
        if payload is None:
            reason = (stderr or stdout or "voice probe produced no JSON").strip()[:240]
            return VoiceCapabilities(reason=f"SAPI probe failed (rc={rc}): {reason}")

        voices = payload.get("voices") or []
        recognizers = payload.get("recognizers") or []
        zh_voices = [
            v for v in voices if isinstance(v, dict) and str(v.get("culture")) == "zh-CN" and v.get("enabled", True)
        ]
        zh_rec = [r for r in recognizers if isinstance(r, dict) and str(r.get("culture")) == "zh-CN"]
        voice_name = str(zh_voices[0].get("name") or "") if zh_voices else ""
        rec_name = str(zh_rec[0].get("name") or "") if zh_rec else ""

        reasons: list[str] = []
        tts = False
        asr = False
        if zh_voices:
            tts, tts_reason = _smoke_tts()
            if not tts:
                reasons.append(f"zh-CN voice {voice_name!r} found but synthesis failed: {tts_reason}")
        else:
            reasons.append("no zh-CN SAPI voice installed (install Microsoft Huihui Desktop zh-CN)")
        if zh_rec:
            asr, asr_reason = _smoke_asr()
            if not asr:
                reasons.append(f"zh-CN recognizer {rec_name!r} found but recognition failed: {asr_reason}")
        else:
            reasons.append("no zh-CN SAPI recognizer installed (install Microsoft Speech Recognizer 8.0 zh-CN)")
        if payload.get("ok") is False:
            reasons.append(str(payload.get("reason") or "SAPI probe failed")[:240])

        return VoiceCapabilities(
            tts=tts,
            asr=asr,
            tts_voice=voice_name,
            asr_recognizer=rec_name,
            reason="; ".join(r for r in reasons if r)[:360],
        )
    finally:
        try:
            out.unlink(missing_ok=True)
        except OSError:
            pass


def _capabilities(force: bool = False) -> VoiceCapabilities:
    global _caps
    with _lock:
        if _caps is None or force:
            _caps = _probe()
            log.info(
                "voice probe: tts=%s (%s) asr=%s (%s)%s",
                "ok" if _caps.tts else "unavailable",
                _caps.tts_voice or "-",
                "ok" if _caps.asr else "unavailable",
                _caps.asr_recognizer or "-",
                f"; reason={_caps.reason}" if _caps.reason else "",
            )
        return _caps


def reset_runtime() -> None:
    """Forget cached capability state (used by tests / after config changes)."""
    global _caps, _last_error
    with _lock:
        _caps = None
        _last_error = None


def availability(force: bool = False) -> dict[str, Any]:
    """``voice`` status block for ``/api/health`` and ``/api/integrations``."""
    return _capabilities(force=force).as_health()


def _fail(reason: str) -> dict[str, Any]:
    global _last_error
    _last_error = reason[:240]
    log.info("voice unavailable: %s", _last_error)
    return {"ok": False, "reason": reason}


# --------------------------------------------------------------------------- #
# TTS
# --------------------------------------------------------------------------- #
def clamp_rate(rate: Any) -> int:
    try:
        value = int(rate)
    except (TypeError, ValueError):
        value = 0
    return max(RATE_MIN, min(RATE_MAX, value))


def cache_key(text: str, rate: int) -> str:
    return hashlib.sha1(f"{rate}\x00{text}".encode("utf-8")).hexdigest()


def synthesize(text: str, rate: int = 0) -> dict[str, Any]:
    """Synthesize ``text`` to a cached WAV.

    Returns ``{"ok": True, "wav_path", "cache": "hit"|"miss", "bytes", "voice",
    "engine", "elapsed_ms"}`` or ``{"ok": False, "reason"}`` -- never raises.
    """
    caps = _capabilities()
    if not caps.tts:
        return _fail(caps.reason or "Chinese TTS unavailable on this host")

    text = (text or "").strip()
    if not text:
        return _fail("text is required")
    if len(text) > MAX_TEXT_CHARS:
        return _fail(f"text too long (max {MAX_TEXT_CHARS} characters)")
    rate_value = clamp_rate(rate)

    cached = _cache_dir() / f"{cache_key(text, rate_value)}.wav"
    if _is_riff_wave_file(cached):
        return {
            "ok": True,
            "wav_path": cached,
            "cache": "hit",
            "bytes": cached.stat().st_size,
            "voice": caps.tts_voice,
            "engine": ENGINE,
            "elapsed_ms": 0,
        }

    started = time.perf_counter()
    tmp = _tmp_dir()
    stamp = f"{os.getpid()}_{int(started * 1000)}_{threading.get_ident() % 10000}"
    text_file = tmp / f"tts_{stamp}.txt"
    wav_file = tmp / f"tts_{stamp}.wav"
    status_file = tmp / f"tts_{stamp}.json"
    try:
        tmp.mkdir(parents=True, exist_ok=True)
        text_file.write_text(text, encoding="utf-8")
        rc, stdout, stderr = _run_script(
            "tts.ps1",
            [
                "-TextFile",
                str(text_file),
                "-OutWav",
                str(wav_file),
                "-Rate",
                str(rate_value),
                "-OutFile",
                str(status_file),
            ],
            _timeout("TTS", DEFAULT_TTS_TIMEOUT),
        )
        status = _read_json(status_file) or {}
        if rc != 0 or not status.get("ok") or not _is_riff_wave_file(wav_file):
            reason = str(status.get("reason") or stderr or stdout or f"tts failed (rc={rc})").strip()
            return _fail(reason[:240])

        target = _cache_dir() / f"{cache_key(text, rate_value)}.wav"
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.replace(wav_file, target)
        except OSError:  # e.g. cross-device temp dir: copy instead
            shutil.copyfile(wav_file, target)
        global _last_error
        _last_error = None
        return {
            "ok": True,
            "wav_path": target,
            "cache": "miss",
            "bytes": target.stat().st_size,
            "voice": str(status.get("voice") or caps.tts_voice),
            "engine": ENGINE,
            "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 1),
        }
    except Exception as exc:  # noqa: BLE001 - TTS must never break the request
        log.exception("TTS failed")
        return _fail(f"tts internal error: {type(exc).__name__}")
    finally:
        for path in (text_file, wav_file, status_file):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass


# --------------------------------------------------------------------------- #
# ASR
# --------------------------------------------------------------------------- #
def normalize_hints(hints: Any) -> list[str]:
    """Accept a JSON array string, a list/tuple or a single phrase."""
    values: list[Any] = []
    if hints is None:
        return []
    if isinstance(hints, str):
        raw = hints.strip()
        if not raw:
            return []
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = [raw]
        values = parsed if isinstance(parsed, list) else [parsed]
    elif isinstance(hints, (list, tuple)):
        values = list(hints)
    else:
        values = [hints]

    cleaned: list[str] = []
    for item in values:
        if not isinstance(item, str):
            continue
        value = item.strip()
        if value and len(value) <= MAX_HINT_CHARS and value not in cleaned:
            cleaned.append(value)
        if len(cleaned) >= MAX_HINTS:
            break
    return cleaned


def transcribe(audio: bytes, hints: Any = None) -> dict[str, Any]:
    """Recognize a WAV clip.

    Returns ``{"ok": True, "text", "confidence", "engine", "segments",
    "mode"}`` or ``{"ok": False, "reason"}`` -- never raises.
    """
    caps = _capabilities()
    if not caps.asr:
        return _fail(caps.reason or "Chinese ASR unavailable on this host")
    if not audio:
        return _fail("empty audio")
    if len(audio) > MAX_AUDIO_BYTES:
        return _fail(f"audio too large (max {MAX_AUDIO_BYTES // 1024} KB)")
    if not _is_riff_wave_bytes(audio):
        return _fail("audio must be a RIFF/WAVE file")

    started = time.perf_counter()
    tmp = _tmp_dir()
    stamp = f"{os.getpid()}_{int(started * 1000)}_{threading.get_ident() % 10000}"
    wav_file = tmp / f"asr_{stamp}.wav"
    hints_file = tmp / f"asr_{stamp}.hints.json"
    status_file = tmp / f"asr_{stamp}.json"
    try:
        tmp.mkdir(parents=True, exist_ok=True)
        wav_file.write_bytes(audio)
        hint_values = normalize_hints(hints)
        args = ["-WavFile", str(wav_file), "-OutFile", str(status_file)]
        if hint_values:
            hints_file.write_text(json.dumps(hint_values, ensure_ascii=False), encoding="utf-8")
            args.extend(["-HintsFile", str(hints_file)])

        rc, stdout, stderr = _run_script(
            "asr.ps1", args, _timeout("ASR", DEFAULT_ASR_TIMEOUT)
        )
        status = _read_json(status_file) or {}
        if rc != 0 and not status:
            reason = (stderr or stdout or f"asr failed (rc={rc})").strip()
            return _fail(reason[:240])
        if not status.get("ok"):
            return _fail(str(status.get("reason") or "speech not recognized")[:240])

        segments = []
        for segment in status.get("segments") or []:
            if isinstance(segment, dict):
                segments.append(
                    {
                        "text": str(segment.get("text") or ""),
                        "confidence": float(segment.get("confidence") or 0.0),
                    }
                )
        global _last_error
        _last_error = None
        return {
            "ok": True,
            "text": str(status.get("text") or "").strip(),
            "confidence": round(float(status.get("confidence") or 0.0), 4),
            "engine": ENGINE,
            "segments": segments,
            "mode": str(status.get("mode") or ""),
            "elapsed_ms": round((time.perf_counter() - started) * 1000.0, 1),
        }
    except Exception as exc:  # noqa: BLE001 - ASR must never break the request
        log.exception("ASR failed")
        return _fail(f"asr internal error: {type(exc).__name__}")
    finally:
        for path in (wav_file, hints_file, status_file):
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass
