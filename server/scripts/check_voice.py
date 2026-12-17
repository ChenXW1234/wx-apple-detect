"""Live verification of the voice endpoints against a *running* backend.

Checks the real Windows SAPI TTS/ASR path end to end:

1. ``GET /api/health`` voice status;
2. ``GET /api/tts`` twice  -> real WAV (RIFF/WAVE), headers ``X-TTS-Cache`` miss
   then hit, Content-Length, measured latency;
3. ``POST /api/asr`` with the synthesized WAV + hints -> real Chinese text.

Writes a machine readable report (default ``server/.tmp/voice_report.json``) and
prints every measured value so the numbers in ``docs/assets/VOICE_STATUS.md`` are
reproducible (no made-up values).

Usage::

    .venv\\Scripts\\python.exe server\\scripts\\check_voice.py --base-url http://127.0.0.1:8787
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import httpx

SERVER_DIR = Path(__file__).resolve().parents[1]
DEFAULT_OUT = SERVER_DIR / ".tmp" / "voice_report.json"
DEFAULT_WAV_DIR = SERVER_DIR / ".tmp" / "voice_demo"

HINT_SETS = [
    ("这周能不能摘", ["这周能不能摘", "现在卖还是再等等", "附近收购点", "预估产量多少", "生成巡检简报"]),
    ("附近收购点", ["这周能不能摘", "现在卖还是再等等", "附近收购点", "预估产量多少", "生成巡检简报"]),
]


def check_riff(data: bytes) -> tuple[bool, str]:
    head = data[:12]
    ok = len(data) >= 44 and head[0:4] == b"RIFF" and head[8:12] == b"WAVE"
    return ok, head.decode("ascii", "replace")


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify /api/tts + /api/asr on a running backend")
    parser.add_argument("--base-url", default="http://127.0.0.1:8787")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--wav-dir", default=str(DEFAULT_WAV_DIR))
    args = parser.parse_args()
    url = args.base_url.rstrip("/")
    out_path = Path(args.out)
    wav_dir = Path(args.wav_dir)
    wav_dir.mkdir(parents=True, exist_ok=True)
    report: dict = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "base_url": url,
        "samples": [],
        "asr": [],
        "ok": False,
    }

    with httpx.Client(timeout=120.0) as client:
        print(f"== GET {url}/api/health")
        health = client.get(f"{url}/api/health").json()
        voice_status = health.get("voice")
        print(f"   voice status: {json.dumps(voice_status, ensure_ascii=False)}")
        report["health_voice"] = voice_status
        if not voice_status or voice_status.get("tts") != "ok":
            print("   TTS unavailable on the server process -> cannot verify")
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
            return 1

        tts_ok = True
        for index, (text, hints) in enumerate(HINT_SETS, start=1):
            print(f"== GET {url}/api/tts  text={text!r}")
            t0 = time.perf_counter()
            r = client.get(f"{url}/api/tts", params={"text": text})
            client_ms = round((time.perf_counter() - t0) * 1000, 1)
            content_type = r.headers.get("content-type", "")
            if r.status_code != 200 or not content_type.startswith("audio/wav"):
                print(f"   FAIL: HTTP {r.status_code} {content_type} {r.text[:300]}")
                report["samples"].append(
                    {"text": text, "ok": False, "status": r.status_code, "body": r.text[:300]}
                )
                tts_ok = False
                continue
            data = r.content
            riff_ok, head = check_riff(data)
            wav_path = wav_dir / f"tts_demo_{index}.wav"
            wav_path.write_bytes(data)
            sample = {
                "text": text,
                "ok": riff_ok,
                "status": r.status_code,
                "content_type": content_type,
                "bytes": len(data),
                "riff_head": head,
                "cache": r.headers.get("x-tts-cache"),
                "voice": r.headers.get("x-tts-voice"),
                "client_ms": client_ms,
                "wav_saved": str(wav_path),
            }
            # second request must be a cache hit
            r2 = client.get(f"{url}/api/tts", params={"text": text})
            sample["second_cache"] = r2.headers.get("x-tts-cache")
            sample["second_same_bytes"] = r2.content == data
            report["samples"].append(sample)
            print(
                f"   HTTP {r.status_code} {content_type} bytes={len(data)} head={head} "
                f"X-TTS-Cache={sample['cache']} second={sample['second_cache']} "
                f"voice={sample['voice']} client={client_ms} ms"
            )
            if not riff_ok or sample["cache"] not in ("hit", "miss"):
                tts_ok = False
            if sample["second_cache"] != "hit" or not sample["second_same_bytes"]:
                tts_ok = False

        if voice_status.get("asr") == "ok":
            for index, (text, hints) in enumerate(HINT_SETS, start=1):
                print(f"== POST {url}/api/asr  (speech = {text!r}, {len(hints)} hints)")
                t0 = time.perf_counter()
                tts = client.get(f"{url}/api/tts", params={"text": text})
                if tts.status_code != 200 or not check_riff(tts.content)[0]:
                    print(f"   FAIL: TTS precondition, HTTP {tts.status_code}")
                    report["asr"].append({"speech": text, "ok": False, "reason": "tts precondition failed"})
                    continue
                files = {"audio": (f"asr_demo_{index}.wav", tts.content, "audio/wav")}
                data = {"hints": json.dumps(hints, ensure_ascii=False)}
                r = client.post(f"{url}/api/asr", files=files, data=data)
                client_ms = round((time.perf_counter() - t0) * 1000, 1)
                body = r.json()
                report["asr"].append(
                    {
                        "speech": text,
                        "hints": hints,
                        "ok": bool(body.get("ok")),
                        "text": body.get("text", ""),
                        "confidence": body.get("confidence"),
                        "engine": body.get("engine"),
                        "reason": body.get("reason"),
                        "client_ms": client_ms,
                    }
                )
                print(
                    f"   HTTP {r.status_code} ok={body.get('ok')} text={body.get('text')!r} "
                    f"confidence={body.get('confidence')} engine={body.get('engine')} "
                    f"client={client_ms} ms"
                )
        else:
            print("   ASR unavailable on the server process -> skipped ASR round-trip")

    tts_verified = bool(report["samples"]) and all(
        s.get("ok") and s.get("second_cache") == "hit" for s in report["samples"]
    )
    asr_verified = bool(report["asr"]) and all(s.get("ok") and s.get("text") for s in report["asr"])
    report["ok"] = bool(tts_verified and (asr_verified or (report["health_voice"] or {}).get("asr") != "ok"))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nreport -> {out_path}")
    if report["ok"]:
        print("VOICE CHECKS PASSED")
        return 0
    print("VOICE CHECKS FAILED")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
