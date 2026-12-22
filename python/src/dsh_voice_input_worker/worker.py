"""Argument parsing, Qwen3-ASR loading, and the JSON-lines worker loop."""

from __future__ import annotations

import argparse
import io
import sys
import time
import traceback
from collections.abc import Sequence
from typing import Any, TextIO

from .protocol import (
    ProtocolError,
    error_message,
    open_protocol_stream,
    parse_request,
    ready_message,
    result_message,
    write_message,
)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    """Parse worker process arguments."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="Local model directory or Hugging Face repo id")
    parser.add_argument("--device", default="auto", help="auto, cpu, mps, or cuda[:N]")
    parser.add_argument("--dtype", default="auto", help="auto, bf16, fp16, or fp32")
    parser.add_argument("--language", default="auto", help="auto or a Qwen3-ASR language name")
    parser.add_argument("--threads", type=int, default=0, help="CPU thread count; 0 keeps the PyTorch default")
    parser.add_argument("--max-new-tokens", type=int, default=512)
    return parser.parse_args(argv)


def resolve_language(value: str) -> str | None:
    """Translate the configured language hint into the Qwen3-ASR argument."""
    return None if value.strip().lower() in ("", "auto", "none") else value.strip()


def load_model(args: argparse.Namespace) -> tuple[Any, str, str, float]:
    """Load Qwen3-ASR and return the model with resolved device, dtype, and load time."""
    import torch
    from qwen_asr import Qwen3ASRModel

    device = args.device
    if device == "auto":
        device = "cuda:0" if torch.cuda.is_available() else "cpu"
    dtype_name = args.dtype
    if dtype_name == "auto":
        dtype_name = "bf16" if device.startswith("cuda") or device == "cpu" else "fp32"
    dtype = {
        "bf16": torch.bfloat16,
        "fp16": torch.float16,
        "fp32": torch.float32,
    }[dtype_name]
    if args.threads > 0:
        torch.set_num_threads(args.threads)
    started = time.monotonic()
    model = Qwen3ASRModel.from_pretrained(
        args.model,
        dtype=dtype,
        device_map=device,
        max_inference_batch_size=1,
        max_new_tokens=args.max_new_tokens,
    )
    return model, device, dtype_name, (time.monotonic() - started) * 1000


def decode_audio(audio_bytes: bytes) -> tuple[Any, int]:
    """Decode WAV bytes into a mono float32 waveform and its sample rate."""
    import numpy as np
    import soundfile as sf

    wav, sample_rate = sf.read(io.BytesIO(audio_bytes), dtype="float32", always_2d=False)
    wav = np.asarray(wav, dtype=np.float32)
    if wav.ndim > 1:
        wav = wav.mean(axis=-1)
    if wav.size == 0:
        raise ValueError("recording contains no audio samples")
    return wav, sample_rate


def transcribe_request(model: Any, language: str | None, request: Any) -> dict[str, Any]:
    """Decode and transcribe one request, returning its protocol response."""
    wav, sample_rate = decode_audio(request.audio)
    started = time.monotonic()
    result = model.transcribe(audio=(wav, sample_rate), language=language)[0]
    return result_message(
        request.request_id,
        result.text,
        result.language,
        wav.size / float(sample_rate),
        time.monotonic() - started,
    )


def serve(model: Any, language: str | None, input_stream: TextIO, output_stream: TextIO) -> None:
    """Serve JSON-lines requests until stdin closes."""
    for line in input_stream:
        line = line.strip()
        if not line:
            continue
        request_id: int | str | None = None
        try:
            request = parse_request(line)
            request_id = request.request_id
            response = transcribe_request(model, language, request)
        except ProtocolError as error:
            response = error_message(request_id, str(error))
        except Exception as error:  # noqa: BLE001 - one bad request must not kill the worker
            traceback.print_exc()
            response = error_message(request_id, f"{type(error).__name__}: {error}")
        write_message(output_stream, response)


def main(argv: Sequence[str] | None = None) -> int:
    """Run the worker process."""
    protocol = open_protocol_stream()
    try:
        args = parse_args(argv)
        model, device, dtype_name, load_ms = load_model(args)
        write_message(protocol, ready_message(device, dtype_name, load_ms))
    except SystemExit as exit_code:
        return int(exit_code.code or 0)
    except Exception as error:  # noqa: BLE001 - startup failure is reported on stderr and exits
        traceback.print_exc()
        print(f"voice-input worker startup failed: {error}", file=sys.stderr, flush=True)
        return 1
    serve(model, resolve_language(args.language), sys.stdin, protocol)
    return 0
