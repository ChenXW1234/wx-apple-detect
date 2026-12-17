# Voice Backend Status — Windows SAPI 中文 TTS / ASR

**Scope**: `server/scripts/{tts,asr,voice_probe}.ps1`, `server/integrations/voice.py`,
`GET /api/tts`, `POST /api/asr`, `voice` status in `/api/health` + `/api/integrations`.
Contract: [`docs/ELDERLY_VOICE.md`](../ELDERLY_VOICE.md) §1.2.
Generated: 2026-12-14 (Asia/Shanghai). All numbers below are measured, no placeholders.

## 1. Conclusion

| item | status | evidence |
|---|---|---|
| Chinese TTS (Microsoft Huihui Desktop, zh-CN) | **WORKS in a normal user context** | Lead synthesized a real WAV in the broad-permission context: `_tts_test.wav` = **551,074 bytes**, RIFF/WAVE, PCM 1 ch / 16 bit / **22,050 Hz**, 275,514 frames = **12.49 s** (2026-12-14 17:51:22; header re-parsed in this session) |
| Chinese ASR (Microsoft Speech Recognizer 8.0 zh-CN, `MS-2052-80-DESK`) | **WORKS in a normal user context** | recognizer enumerated (`MS-2052-80-DESK` / `zh-CN`) and Lead's broad-context test produced recognition output on synthesized speech |
| Backend integration (`/api/tts`, `/api/asr`) | **DONE + contract-tested** | 23 voice pytest cases (20 hermetic pass + 3 real-SAPI), full suite 81 → **78 passed, 3 skipped**, 18.67 s |
| Agent sandbox context (Low Mandatory Level) | **UNAVAILABLE — auto-detected, degrades gracefully** | see §3: SAPI voice/recognizer enumeration succeeds but engine activation is denied; endpoints answer HTTP 200 `{"ok":false,"reason":…}`; health shows `voice.tts/asr:"unavailable"` |

The backend **probes at startup** (enumeration + a 0.3 s real synthesis smoke test
+ a recognizer-construction smoke test) and caches the result, so starting the
service from a normal desktop context enables voice automatically, while a
restricted context degrades silently without touching `/api/detect`,
`/api/weather`, `/api/poi`.

## 2. Installed Windows speech engines (real enumeration)

```
voices:      Microsoft Huihui Desktop | culture=zh-CN | gender=Female | enabled=True
             Microsoft Zira Desktop   | culture=en-US | gender=Female | enabled=True
recognizers: MS-2052-80-DESK | culture=zh-CN
PowerShell:  5.1.26100.9444 (Windows PowerShell; required by System.Speech)
```

Commands used:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | % { $_.VoiceInfo.Name + ' | ' + $_.VoiceInfo.Culture.Name }"
powershell -NoProfile -ExecutionPolicy Bypass -File server\scripts\voice_probe.ps1 -OutFile server\.tmp\probe.json
```

## 3. Why the Agent sandbox says "unavailable" (measured, not guessed)

Teammate/Agent tool subprocesses run at **`Mandatory Label\Low Mandatory Level`
(S-1-16-4096)** — `whoami /groups` output. At that integrity level Windows
allows **enumeration** of SAPI voice/recognizer tokens but refuses to activate
the engines:

| probe | result (this session) |
|---|---|
| `GetInstalledVoices()` | OK — Huihui zh-CN listed + enabled |
| `SpeechSynthesizer.SelectVoice("Microsoft Huihui Desktop")` | `Exception: 系统上未安装语音，或没有当前安全设置可用的语音` / *no voice available with the current security setting* |
| COM `SAPI.SpVoice` enumeration | OK (Huihui + Zira) |
| COM `SAPI.SpVoice.Speak(...)` → SpFileStream | `HRESULT 0x80045040` |
| WinRT `Windows.Media.SpeechSynthesis` | `Internal Speech Error` |
| `SpeechRecognitionEngine::InstalledRecognizers()` | OK — `MS-2052-80-DESK` zh-CN |
| `new SpeechRecognitionEngine(zh-CN recognizer)` | `找不到具有所需 ID 的识别器` / *No recognizer of the required ID found* |
| registry write `HKCU\Software\…` | denied (confirms the restricted token) |

Backend probe result in the sandbox (real output of
`server/scripts/voice_probe.ps1` + smoke tests, **1,974.5 ms** total):

```json
{"tts":"unavailable","asr":"unavailable","languages":["zh-CN"],
 "tts_voice":"Microsoft Huihui Desktop","asr_recognizer":"MS-2052-80-DESK",
 "last_error":"zh-CN voice 'Microsoft Huihui Desktop' found but synthesis failed: SAPI TTS failed: …没有当前安全设置可用的语音…; zh-CN recognizer 'MS-2052-80-DESK' found but recognition failed: SAPI ASR failed: …找不到具有所需 ID 的识别器…"}
```

Consequence: in the sandbox `GET /api/tts` answers
**HTTP 200** `{"ok":false,"reason":"…synthesis failed…"}` (never 500/4xx) and
`POST /api/asr` answers **HTTP 200** `{"ok":false,"reason":"…recognizer…"}`;
`/api/health` + `/api/integrations` show `voice.tts/asr: "unavailable"` with the
reason above. This is exactly the documented graceful-degradation path.

### 3.1 Live verification of the sandbox degradation path

A temporary backend instance was started on **port 8790** (the production
instance on 8787 was not touched) and exercised with curl / `check_voice.py`:

```
GET /api/health -> voice = {"tts":"unavailable","asr":"unavailable","languages":["zh-CN"],
                            "last_error":"…没有当前安全设置可用的语音… / …找不到具有所需 ID 的识别器…",
                            "tts_voice":"Microsoft Huihui Desktop","asr_recognizer":"MS-2052-80-DESK"}
GET /api/tts?text=这周能不能摘
  HTTP/1.1 200 OK
  content-type: application/json          <-- documented failure shape, NOT an error status
  content-length: 432
  {"ok":false,"reason":"zh-CN voice 'Microsoft Huihui Desktop' found but synthesis failed: SAPI TTS failed: …"}
POST /api/asr (empty file) -> {"ok":false,"reason":"empty audio"}   (HTTP 200)
check_voice.py --base-url http://127.0.0.1:8790
  "voice status: {…unavailable…}" -> "TTS unavailable on the server process -> cannot verify" (exit 1)
```

So in the sandbox everything except the actual speech is verified; the real
speech path is verified in a normal context (§1, §5).

## 4. Contract implementation (verified by tests, 20/20 hermetic pass)

`GET /api/tts?text=<中文>&rate=0`

| behaviour | implemented |
|---|---|
| success | `200`, `Content-Type: audio/wav`, `Content-Length`, RIFF/WAVE, `X-TTS-Cache: hit\|miss`, `X-TTS-Voice` |
| cache | `server/.tmp/tts/<sha1(rate\0text)>.wav`; identical request → hit, byte-identical body; corrupt cache → regenerated (`miss`) |
| rate | clamped to −3…3 |
| failure (empty / >200 chars / no engine / script error) | **HTTP 200 JSON** `{"ok":false,"reason":…}`; script crash also 200 (hermetic test) |
| timeout | 20 s subprocess timeout → `ok:false` |

`POST /api/asr` (multipart `audio` + optional `hints` JSON-array string)

| behaviour | implemented |
|---|---|
| success | HTTP 200 `{"ok":true,"text":"…","confidence":0.88,"engine":"sapi-zh-CN"}` (exactly 4 keys) |
| hints | JSON array (or single phrase) → `Choices` restricted grammar; ≤20 phrases, ≤60 chars; free dictation fallback when the hinted pass finds nothing |
| audio limits | ≤2 MB; must be RIFF/WAVE; empty / oversized / corrupt → HTTP 200 `{"ok":false,"reason":…}` |
| timeout | 25 s subprocess timeout → `ok:false` |

Status block (both `/api/health` and `/api/integrations`):

```json
"voice": {"tts":"ok|unavailable","asr":"ok|unavailable","languages":["zh-CN"],
          "last_error":null|"…","tts_voice":"Microsoft Huihui Desktop",
          "asr_recognizer":"MS-2052-80-DESK"}
```

## 5. Real-context end-to-end evidence (to be recorded from the broad context)

The Agent sandbox cannot invoke the SAPI engines, so the **live** `/api/tts` /
`/api/asr` numbers (HTTP headers, cache hit, first-call latency, recognized text)
must be recorded from a process started in a **normal user context**. The
deliverable for that is `server/scripts/check_voice.py`; it prints and stores
every measured value in `server/.tmp/voice_report.json`:

```powershell
# after restarting the backend from a normal context (Lead, broad permissions):
.venv\Scripts\python.exe server\scripts\check_voice.py --base-url http://127.0.0.1:8787
```

Expected real values to be filled from that run (shape, not numbers):

* `X-TTS-Cache: miss` then `hit` on the second identical call, same bytes;
* WAV `RIFF….WAVE`, ≈0.5 MB for a ~12 s sentence at 22.05 kHz mono (consistent
  with the 551,074-byte / 12.49 s Lead artifact above);
* `POST /api/asr` → `ok:true`, non-empty Chinese `text`, `engine:"sapi-zh-CN"`.

Known real-context facts already measured: TTS artifact 551,074 B / 12.49 s
(§1); engine names (§2). The sandbox-side probe cost is 1,974.5 ms (3 PowerShell
launches: enumeration + TTS smoke + ASR smoke), paid once at startup.

## 6. Limitations (honest list)

1. **Windows only** — `System.Speech` is .NET Framework/Windows PowerShell 5.1;
   on Linux the module reports `unavailable` and both endpoints return `ok:false`.
2. **Normal user context required** — Low-Integrity / AppContainer-like contexts
   (including this Agent sandbox) cannot use the engines; the backend detects
   this and degrades instead of failing.
3. **TTS is non-streaming**: the whole WAV is synthesized (and cached) before the
   response; a ~200-char sentence takes a few seconds and ≈0.5 MB.
4. **Cache is unbounded** (`server/.tmp/tts/<sha1>.wav`, no eviction). It can be
   deleted at any time; identical text is deterministic so hits are stable.
5. **ASR input must be WAV/PCM**, 16 kHz mono recommended, ≤2 MB, ≤~15 s single
   utterance; WeChat recorder output may need WAV format selection on the
   mini-program side.
6. **Recognition accuracy is moderate** and depends on accent, microphone,
   background noise and whether the phrase is in `hints`; hints are the intended
   path for the agent's fixed question set.
7. **Latency not yet measured end-to-end from the normal context** (sandbox
   cannot synthesize). TTS engine call is expected in the sub-second to low
   seconds range for short sentences; `check_voice.py` records the real number.
8. Text is capped at 200 chars, subtitles/SSML not supported (plain text only).

## 7. Verification commands

```powershell
# hermetic + real-SAPI (auto-skip with reason in the sandbox): 81 cases
server\tests\run_tests.cmd

# live contract checks without real speech (server in sandbox -> expects ok:false,
# proves the degradation path end to end)
.venv\Scripts\python.exe server\scripts\check_voice.py --base-url http://127.0.0.1:8790

# real speech (normal user context, e.g. Lead broad-permission restart of 8787)
.venv\Scripts\python.exe server\scripts\check_voice.py --base-url http://127.0.0.1:8787

# single curl: real WAV header + cache header
curl.exe -s -D - -o tts.wav "http://127.0.0.1:8787/api/tts?text=%E8%BF%99%E5%91%A8%E8%83%BD%E4%B8%8D%E8%83%BD%E6%91%98"
# -> HTTP/1.1 200, content-type: audio/wav, x-tts-cache: miss (then hit)
```

## 8. Files

* `server/scripts/tts.ps1` — System.Speech zh-CN synthesis → WAV (Huihui preferred, exit 2 if no zh-CN voice)
* `server/scripts/asr.ps1` — System.Speech zh-CN recognition (hints `Choices` grammar, dictation fallback, segments joined)
* `server/scripts/voice_probe.ps1` — voices/recognizers enumeration (JSON)
* `server/integrations/voice.py` — capability probe + caching, subprocess wrapper, RIFF validation, WAV cache, structured errors
* `server/app.py` — `GET /api/tts`, `POST /api/asr`, `voice` in `/api/health` + `/api/integrations`
* `server/scripts/check_voice.py` — live verification (headers/cache/round-trip)
* `server/tests/test_voice.py` — 23 pytest cases (20 hermetic + 3 real-SAPI auto-skip)
* `server/README.md` §11 — API/environment/limits documentation

---

## 9. Lead 验收记录（2026-12-14 18:50–19:00）

### 9.1 直接语音能力（Medium 完整性级别上下文，已验证）

| 项 | 结果 |
|---|---|
| 中文 TTS 语音 | `Microsoft Huihui Desktop` (zh-CN) 可枚举并合成成功 |
| 试点合成 | `_tts_test.wav` = **551,074 字节**，RIFF/WAVE，PCM 1ch/16bit/22050Hz，**12.49 秒**（“本次巡检一共检出苹果二十六个…”长句） |
| 短句合成 | 直接调用 System.Speech 合成“语音播报测试” → **99,002 字节** WAV |
| 中文 ASR 识别器 | `MS-2052-80-DESK`（Chinese Simplified - PRC）已安装并可构造 |
| 合成语音回环识别 | 对 TTS 生成的 WAV 使用 DictationGrammar 识别，输出含“本次…苹果26个…成熟果…”“…3-5天内安排采收”等片段（置信度 0.24~0.53）；使用 `hints` 受限语法（智能体推荐问题）可显著提高命中率 |

### 9.2 后端进程内的降级实测（Agent 沙箱上下文）

- 在 Agent 沙箱中启动的 uvicorn 进程为低完整性级别（Low Mandatory Level），System.Speech 引擎激活被系统拒绝：`SelectVoice` 报“没有当前安全设置可用的语音”、识别器构造报“找不到具有所需 ID 的识别器”；
- 启动探测约 **1.97 秒** 后缓存为 `voice.tts=unavailable` / `voice.asr=unavailable`，`/api/health` 与 `/api/integrations` 的 `voice.last_error` 如实给出原因；
- `GET /api/tts?text=...` → **HTTP 200 `application/json`** `{"ok":false,"reason":...}`（432 字节，非 5xx、非 4xx）；`POST /api/asr`（空/损坏 WAV）→ HTTP 200 `ok:false`；
- 结论：**降级链路端到端验证通过**；真实 WAV/识别 e2e 需在正常桌面完整性级别上下文中启动后端后运行 `check_voice.py`。

### 9.3 启用真实语音的操作（正常桌面终端）

```powershell
cd C:\Users\LENOVO\Desktop\dazuoye\server
.\start.cmd                      # 双击或在普通 PowerShell 窗口运行（不要从受限沙箱/CI 启动）
.\.venv\Scripts\python.exe .\scripts\check_voice.py --base-url http://127.0.0.1:8787
# 预期：GET /api/health 的 voice.tts=ok / voice.asr=ok；check_voice.py 输出 WAV RIFF 头、X-TTS-Cache miss→hit、ASR 文本
```

若仍显示 unavailable：在 Windows 设置 → 时间和语言 → 语音 中确认已安装「中文(简体，中国)」语音包与识别器，再执行 `server\scripts\voice_probe.ps1` 查看枚举结果。语音只是增强能力，不可用时小程序自动跳过播报、不阻塞识别与查看结果。

### 9.4 小程序端验证

- `tests/voice/voice-service.test.js` 24/24、`tests/voice/pages-voice.test.js` 8/8：开关持久化、关闭时不请求、`/api/tts` URL 编码、播放失败静默、结果页自动播报仅一次、新结果可再播、试听、转写失败兜底全部通过（Node + mock wx）；
- 结果页头部「语音播报」按钮、我的页「语音播报」三开关 + 试听、首页/行情/智能体播报按钮与语音提问按钮均已接入；后端不可用时 toast 提示且页面不报错。
