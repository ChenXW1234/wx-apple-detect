<#
.SYNOPSIS
    Windows SAPI (System.Speech) Chinese TTS helper for the apple-maturity backend.

.DESCRIPTION
    Reads UTF-8 text from -TextFile, synthesizes it with an installed zh-CN voice
    (prefers "Microsoft Huihui Desktop", falls back to any enabled zh-CN voice)
    and writes a RIFF/WAVE file to -OutWav.

    Text is passed through a file on purpose: the backend may synthesize Chinese
    sentences containing quotes/spaces and those must not be parsed as command
    line arguments nor hit the console code page.

    Exit codes: 0 = ok, 2 = no zh-CN voice installed, 1 = any other failure.
    The machine readable result is written to -OutFile as UTF-8 JSON.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File tts.ps1 -TextFile in.txt -OutWav out.wav -Rate 0 -OutFile status.json
#>
param(
    [Parameter(Mandatory = $true)][string]$TextFile,
    [Parameter(Mandatory = $true)][string]$OutWav,
    [int]$Rate = 0,
    [string]$OutFile = ""
)

$ErrorActionPreference = "Stop"
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:Result = @{ ok = $false; reason = ""; voice = ""; rate = $Rate; bytes = 0 }

function Write-Result {
    param([bool]$Ok, [string]$Reason)
    $script:Result.ok = $Ok
    $script:Result.reason = $Reason
    $json = $script:Result | ConvertTo-Json -Compress -Depth 4
    if ($OutFile) {
        try { [System.IO.File]::WriteAllText($OutFile, $json, $script:Utf8NoBom) } catch { }
    }
    Write-Output $json
}

try {
    if (-not (Test-Path -LiteralPath $TextFile)) {
        Write-Result $false "text file not found"
        exit 1
    }
    $text = [System.IO.File]::ReadAllText($TextFile, [System.Text.Encoding]::UTF8).Trim()
    if ([string]::IsNullOrWhiteSpace($text)) {
        Write-Result $false "empty text"
        exit 1
    }

    Add-Type -AssemblyName System.Speech
    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $synth.Volume = 100

    $zhVoices = @($synth.GetInstalledVoices() | Where-Object {
            $_.Enabled -and $_.VoiceInfo.Culture.Name -eq "zh-CN"
        })
    if ($zhVoices.Count -eq 0) {
        $synth.Dispose()
        $script:Result.reason = "no zh-CN SAPI voice installed (install Microsoft Huihui Desktop zh-CN)"
        Write-Result $false $script:Result.reason
        exit 2
    }
    # Prefer the Huihui Desktop voice, otherwise the first enabled zh-CN voice.
    $voice = $zhVoices | Sort-Object -Property @{ Expression = { if ($_.VoiceInfo.Name -match "Huihui") { 0 } else { 1 } } } | Select-Object -First 1
    $synth.SelectVoice($voice.VoiceInfo.Name)
    $script:Result.voice = $voice.VoiceInfo.Name

    if ($Rate -lt -10) { $Rate = -10 }
    if ($Rate -gt 10) { $Rate = 10 }
    $synth.Rate = $Rate
    $script:Result.rate = $Rate

    $outDir = Split-Path -Parent $OutWav
    if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
        New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    }
    if (Test-Path -LiteralPath $OutWav) { Remove-Item -LiteralPath $OutWav -Force }

    $synth.SetOutputToWaveFile($OutWav)
    $synth.Speak($text)
    $synth.SetOutputToNull()
    $synth.Dispose()

    if (-not (Test-Path -LiteralPath $OutWav)) {
        Write-Result $false "synthesizer produced no output file"
        exit 1
    }
    $bytes = (Get-Item -LiteralPath $OutWav).Length
    if ($bytes -lt 1024) {
        Write-Result $false "synthesized WAV too small ($bytes bytes)"
        exit 1
    }
    $head = New-Object byte[] 12
    $stream = [System.IO.File]::OpenRead($OutWav)
    try { [void]$stream.Read($head, 0, 12) } finally { $stream.Dispose() }
    $riff = [System.Text.Encoding]::ASCII.GetString($head, 0, 4)
    $wave = [System.Text.Encoding]::ASCII.GetString($head, 8, 4)
    if ($riff -ne "RIFF" -or $wave -ne "WAVE") {
        Write-Result $false "output is not a RIFF/WAVE file"
        exit 1
    }

    $script:Result.bytes = $bytes
    Write-Result $true ""
    exit 0
} catch {
    $script:Result.reason = "SAPI TTS failed: " + $_.Exception.Message
    Write-Result $false $script:Result.reason
    exit 1
}
