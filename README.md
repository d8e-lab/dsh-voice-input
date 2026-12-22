# @local/voice-input

Local voice input for the DSH Web composer. It records from the browser microphone, transcribes on the machine running DSH with the `Qwen3-ASR-1.7B` model, and inserts the transcript into the draft with a speech-to-text note for the model.

## What it provides

- **Alt+Shift+V toggle**: press `Alt+Shift+V` to start recording and press it again to stop and transcribe. The combination is registered as a fixed input action and appears in the Keyboard shortcuts reference.
- **Composer microphone button**: the same start, stop, cancel, insert, and retry actions are available between the model selector and Send.
- **Speech-to-text annotation**: every inserted transcript is prefixed with the configured `annotation` line, so the user message sent to the model says that the text came from speech-to-text and may contain recognition errors.
- **Incremental live transcript**: while recording, the transcript is written into the composer draft at the starting caret and replaced as new context revises earlier characters. Speech segments end after `segmentSilenceMs` of silence or `maxSegmentSeconds`, are transcribed once, and stay in the transcript; stopping only transcribes the remaining tail. The committed text plus that tail becomes the final draft text, so earlier audio is not transcribed again. If the caret moves or the draft changes, live text falls back to a caption above the composer.
- **Local recognition**: audio goes from the browser to the authenticated Host route `POST /api/voice-input.transcribe`, then to one lazy Python worker that loads Qwen3-ASR-1.7B once and serves requests serially.

See [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) for the full implementation, configuration, verification, and reuse guide, and [docs/MODEL_DEPLOYMENT.md](docs/MODEL_DEPLOYMENT.md) for model/runtime deployment and offline setup (Chinese).

## Setup

Clone the repository and enter it:

```sh
git clone https://github.com/d8e-lab/dsh-voice-input.git
cd dsh-voice-input
```

Run the setup script once on the machine running DSH:

```sh
bash scripts/setup.sh
```

When the repository lives inside a DSH workspace at `plugins/voice-input`, the equivalent path is `bash plugins/voice-input/scripts/setup.sh`. Install the directory from **Plugins > Add plugin** (or as a local bundle), then reload the page.

It creates a Python 3.12 virtual environment under `$DSH_HOME/voice-input/venv`, installs PyTorch (CUDA when a GPU is detected, otherwise CPU), `qwen-asr`, and the `python/` worker package, and downloads `Qwen/Qwen3-ASR-1.7B` into `$DSH_HOME/voice-input/model` (about 4.4 GB). Set `HF_ENDPOINT=https://hf-mirror.com` (and optionally a PyPI mirror such as `UV_DEFAULT_INDEX=https://mirrors.aliyun.com/pypi/simple/`) before running it if the default package and model hosts are slow. If the Hugging Face download stalls, download the same model with ModelScope instead: `pip install -U modelscope && modelscope download --model Qwen/Qwen3-ASR-1.7B --local_dir "$DSH_HOME/voice-input/model"`.

The plugin uses `$DSH_HOME/voice-input/venv/bin/python` and `$DSH_HOME/voice-input/model` by default. When `nvidia-smi` succeeds or `/dev/nvidia0` or `/dev/dxg` exists, setup installs CUDA PyTorch (`cu128`) and the worker's `device: auto` selects `cuda:0`; otherwise it installs CPU PyTorch and runs on the AVX-512 BF16 CPU. Set `VOICE_INPUT_TORCH_INDEX=https://download.pytorch.org/whl/cu128` to force CUDA PyTorch when GPU detection is hidden by a sandbox. `GET /api/voice-input.config` reports the loaded worker's device and dtype under `worker` after its first request.

## Configuration

The bundle patch inserts one Host row. Override these fields in the profile patch or the plugin's `cordis.patch.yml`:

| Field | Default | Meaning |
|---|---|---|
| `dataDir` | `$DSH_HOME/voice-input` | Runtime root for the venv and model |
| `python` | `dataDir/venv/bin/python` | Worker interpreter |
| `model` | `dataDir/model` | Local model directory or Hugging Face repo id |
| `device` | `auto` | `auto`, `cpu`, `mps`, or `cuda[:N]` |
| `dtype` | `auto` | `auto`, `bf16`, `fp16`, or `fp32` |
| `language` | `auto` | `auto` or a Qwen3-ASR language name such as `Chinese` |
| `shortcut` | `{ code: KeyV, modifiers: [alt, shift] }` | Fixed recording toggle |
| `annotation` | Chinese speech-to-text note | Prefix inserted before every transcript; set an empty string to disable |
| `threads` | `0` | CPU threads; `0` keeps the PyTorch default |
| `maxNewTokens` | `512` | Maximum generated transcript tokens |
| `maxAudioBytes` | `4 MiB` | Maximum WAV upload size |
| `maxDurationSeconds` | `120` | Maximum recording length |
| `streaming` | `true` | Write live transcript into the draft while recording |
| `streamingIntervalMs` | `600` | Live preview and segment-check interval |
| `segmentSilenceMs` | `450` | Silence that commits the current speech segment |
| `maxSegmentSeconds` | `8` | Longest speech segment before a forced commit |
| `vadThreshold` | `0.01` | RMS amplitude treated as speech by the segmenter |
| `idleTimeoutMs` | `1800000` | Release the worker after this idle period; `0` keeps it warm |
| `startupTimeoutMs` | `300000` | First model-load deadline |
| `requestTimeoutMs` | `300000` | Per-transcription deadline |
| `hfEndpoint` | empty | Optional `HF_ENDPOINT` value for model downloads |

## Notes

- The browser asks for microphone permission on the first recording. Recording requires HTTPS or a loopback origin.
- The transcript is inserted at the composer selection where recording started. If the draft changed while transcription ran, the transcript stays available with an **Insert transcript** action.
- Live text updates never replace existing reference chips or user-typed text; they replace only the plain range inserted by the current recording. Cancel or a failed recording removes that live range.
- The worker exits on plugin unload and after the idle timeout; the model files stay on disk. The Host logs a diagnostic when the interpreter or model is unavailable.
- Recognition is serialized per worker. Streaming commits speech segments as you talk and only transcribes the unfinished tail on stop; it is not token-level streaming and there is no wake word. If the configured combination is claimed by the operating system or browser on a desktop environment, change `shortcut` or use the composer microphone button.
