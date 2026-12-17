<#
.SYNOPSIS
    Probe installed Windows SAPI voices / recognizers and report them as JSON.

.DESCRIPTION
    Used by the backend at startup to decide whether the TTS / ASR endpoints are
    available (``voice.tts/asr: ok|unavailable``). Enumeration only -- it never
    synthesizes or recognizes, so it is fast and side-effect free.

    Result (also written to -OutFile as UTF-8 JSON):
      {ok, voices:[{name,culture,enabled}], recognizers:[{name,culture}]}

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File voice_probe.ps1 -OutFile probe.json
#>
param([string]$OutFile = "")

$ErrorActionPreference = "Stop"
$utf8 = New-Object System.Text.UTF8Encoding($false)
$result = @{ ok = $false; reason = ""; voices = @(); recognizers = @() }

function Write-Result {
    $json = $result | ConvertTo-Json -Compress -Depth 5
    if ($OutFile) {
        try { [System.IO.File]::WriteAllText($OutFile, $json, $utf8) } catch { }
    }
    Write-Output $json
}

try {
    Add-Type -AssemblyName System.Speech

    $voices = New-Object System.Collections.ArrayList
    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    try {
        foreach ($installed in $synth.GetInstalledVoices()) {
            $info = $installed.VoiceInfo
            [void]$voices.Add(@{
                    name    = [string]$info.Name
                    culture = [string]$info.Culture.Name
                    enabled = [bool]$installed.Enabled
                })
        }
    } finally {
        $synth.Dispose()
    }

    $recognizers = New-Object System.Collections.ArrayList
    foreach ($info in [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()) {
        [void]$recognizers.Add(@{
                name    = [string]$info.Name
                culture = [string]$info.Culture.Name
            })
    }

    $result.voices = @($voices)
    $result.recognizers = @($recognizers)
    $result.ok = $true
    Write-Result
    exit 0
} catch {
    $result.reason = "SAPI probe failed: " + $_.Exception.Message
    Write-Result
    exit 1
}
