# dsh-voice-input-worker

Python JSON-lines worker for the `@local/voice-input` DeepSeek Harness bundle. It loads `Qwen3-ASR-1.7B` once, reports readiness on stdout, and transcribes 16 kHz mono PCM16 WAV recordings sent over stdin.

## Protocol

After startup, the worker writes one ready line:

```json
{"type":"ready","device":"cuda:0","dtype":"bf16","loadMs":2207}
```

Each request is one JSON line:

```json
{"id":1,"audioBase64":"<canonical base64 WAV>"}
```

Each response is one JSON line on stdout:

```json
{"id":1,"ok":true,"text":"识别文本","language":"Chinese","audioSeconds":5,"inferenceSeconds":0.42}
```

Errors use:

```json
{"id":1,"ok":false,"error":"RuntimeError: ..."}
```

The original stdout file descriptor is reserved for protocol lines; all library output is redirected to stderr.

## Commands

The plugin's `scripts/setup.sh` installs this package editable into the runtime virtual environment. For direct development after the runtime is installed:

```sh
"$DSH_HOME/voice-input/venv/bin/python" -m dsh_voice_input_worker --help
uv run --project python --group test pytest
```

`torch` and `torchaudio` are installed by `scripts/setup.sh` from the CPU or `cu128` PyTorch index so GPU wheels are selected explicitly; `qwen-asr` and the worker package are installed separately.

## Layout

| Path | Role |
|---|---|
| `src/dsh_voice_input_worker/protocol.py` | JSON-lines request/response encoding and validation |
| `src/dsh_voice_input_worker/worker.py` | argument parsing, model loading, transcription loop |
| `tests/` | dependency-free protocol and CLI tests |
