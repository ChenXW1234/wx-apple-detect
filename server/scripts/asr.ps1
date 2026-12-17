<#
.SYNOPSIS
    Windows SAPI (System.Speech) Chinese ASR helper for the apple-maturity backend.

.DESCRIPTION
    Recognizes a WAV file with the installed zh-CN SpeechRecognitionEngine.

    With -HintsFile (UTF-8 JSON array of short phrases) a restricted grammar is
    built from Choices, which drastically improves accuracy for the mini
    program's fixed question set ("这周能不能摘", "现在卖还是再等等", ...).
    The audio is recognized in segments (Recognize() until the stream is drained
    or the timeout is hit) and the segment texts are concatenated.

    If the hints pass yields nothing, the script retries once with a free-form
    DictationGrammar (documented fallback in docs/ELDERLY_VOICE.md §1.2).

    Exit codes: 0 = ok, 2 = no zh-CN recognizer installed, 1 = any other failure.
    Result JSON (UTF-8, written to -OutFile and stdout):
      {ok, text, confidence, segments:[{text,confidence}], engine, recognizer, mode}

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File asr.ps1 -WavFile in.wav -HintsFile hints.json -OutFile result.json
#>
param(
    [Parameter(Mandatory = $true)][string]$WavFile,
    [string]$HintsFile = "",
    [string]$OutFile = "",
    [int]$TimeoutSec = 20,
    [int]$MaxSegments = 20
)

$ErrorActionPreference = "Stop"
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:Result = @{
    ok         = $false
    text       = ""
    confidence = 0.0
    segments   = @()
    engine     = "sapi-zh-CN"
    recognizer = ""
    mode       = ""
    reason     = ""
}

function Write-Result {
    param([bool]$Ok, [string]$Reason)
    $script:Result.ok = $Ok
    $script:Result.reason = $Reason
    $json = $script:Result | ConvertTo-Json -Compress -Depth 5
    if ($OutFile) {
        try { [System.IO.File]::WriteAllText($OutFile, $json, $script:Utf8NoBom) } catch { }
    }
    Write-Output $json
}

function Read-Hints([string]$Path) {
    $list = New-Object System.Collections.ArrayList
    if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $list }
    try {
        $raw = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
        $parsed = $raw | ConvertFrom-Json
        foreach ($item in @($parsed)) {
            $value = ([string]$item).Trim()
            if ($value) { [void]$list.Add($value) }
        }
    } catch { }
    return $list
}

function Invoke-RecognitionPass {
    param(
        [System.Speech.Recognition.SpeechRecognitionEngine]$Engine,
        [string]$Mode
    )
    $segments = New-Object System.Collections.ArrayList
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    $Engine.SetInputToWaveFile($WavFile)
    try {
        while ((Get-Date) -lt $deadline -and $segments.Count -lt $MaxSegments) {
            $recognized = $Engine.Recognize([TimeSpan]::FromSeconds(5))
            if ($null -eq $recognized) { break }
            $text = ""
            if ($recognized.Text) { $text = $recognized.Text.Trim() }
            if (-not $text) { continue }
            [void]$segments.Add(@{
                    text       = $text
                    confidence = [Math]::Round([double]$recognized.Confidence, 4)
                })
        }
    } finally {
        $Engine.UnloadAllGrammars()
    }
    return , $segments
}

try {
    if (-not (Test-Path -LiteralPath $WavFile)) {
        Write-Result $false "wav file not found"
        exit 1
    }
    $head = New-Object byte[] 12
    $stream = [System.IO.File]::OpenRead($WavFile)
    try { [void]$stream.Read($head, 0, 12) } finally { $stream.Dispose() }
    if ($head.Length -lt 12 -or
        [System.Text.Encoding]::ASCII.GetString($head, 0, 4) -ne "RIFF" -or
        [System.Text.Encoding]::ASCII.GetString($head, 8, 4) -ne "WAVE") {
        Write-Result $false "input is not a RIFF/WAVE file (SAPI ASR needs WAV)"
        exit 1
    }

    Add-Type -AssemblyName System.Speech
    $recognizers = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
            Where-Object { $_.Culture.Name -eq "zh-CN" })
    if ($recognizers.Count -eq 0) {
        $script:Result.reason = "no zh-CN SAPI recognizer installed (install Microsoft Speech Recognizer 8.0 zh-CN)"
        Write-Result $false $script:Result.reason
        exit 2
    }
    $recognizerInfo = $recognizers | Select-Object -First 1

    $hints = Read-Hints $HintsFile
    $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($recognizerInfo)
    $script:Result.recognizer = $recognizerInfo.Name
    $engine.InitialSilenceTimeout = [TimeSpan]::FromSeconds(3)
    $engine.BabbleTimeout = [TimeSpan]::FromSeconds(0)
    $engine.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(400)
    $engine.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(700)

    $segments = New-Object System.Collections.ArrayList
    $mode = "dictation"

    if ($hints.Count -gt 0) {
        # Restricted grammar: one alternative per hint phrase.
        $choices = New-Object System.Speech.Recognition.Choices
        foreach ($hint in $hints) { $choices.Add($hint) }
        $builder = New-Object System.Speech.Recognition.GrammarBuilder
        $builder.Append($choices)
        $grammar = New-Object System.Speech.Recognition.Grammar($builder)
        $grammar.Name = "voice-hints"
        $engine.LoadGrammar($grammar)
        $segments = Invoke-RecognitionPass -Engine $engine -Mode "hints"
        $mode = "hints"
    }

    if ($segments.Count -eq 0) {
        # Fallback (also the only pass when no hints were given): free dictation.
        $dictation = New-Object System.Speech.Recognition.DictationGrammar
        $engine.LoadGrammar($dictation)
        $segments = Invoke-RecognitionPass -Engine $engine -Mode "dictation"
        $mode = "dictation"
    }

    try { $engine.Dispose() } catch { }

    if ($segments.Count -eq 0) {
        $script:Result.mode = $mode
        Write-Result $false "no speech recognized"
        exit 0
    }

    $texts = New-Object System.Collections.ArrayList
    $best = 0.0
    foreach ($segment in $segments) {
        [void]$texts.Add([string]$segment.text)
        $value = [double]$segment.confidence
        if ($value -gt $best) { $best = $value }
    }
    $script:Result.text = ($texts -join "")
    $script:Result.confidence = [Math]::Round($best, 4)
    $script:Result.segments = @($segments)
    $script:Result.mode = $mode
    Write-Result $true ""
    exit 0
} catch {
    $script:Result.reason = "SAPI ASR failed: " + $_.Exception.Message
    Write-Result $false $script:Result.reason
    exit 1
}
