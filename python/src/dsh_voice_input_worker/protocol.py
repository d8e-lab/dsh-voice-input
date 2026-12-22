"""JSON-lines protocol helpers for the voice input worker."""

from __future__ import annotations

import base64
import binascii
import json
import os
from dataclasses import dataclass
from typing import Any, TextIO


class ProtocolError(ValueError):
    """Raised when one input line is not a valid worker request."""


@dataclass(frozen=True)
class TranscribeRequest:
    """One decoded transcription request."""

    request_id: int | str
    audio: bytes


def open_protocol_stream() -> TextIO:
    """Reserve the original stdout for protocol lines and redirect library output to stderr."""
    protocol_fd = os.dup(1)
    os.dup2(2, 1)
    return os.fdopen(protocol_fd, "w", encoding="utf-8", buffering=1)


def write_message(stream: TextIO, message: dict[str, Any]) -> None:
    """Write and flush one JSON line."""
    stream.write(json.dumps(message, ensure_ascii=False) + "\n")
    stream.flush()


def parse_request(line: str) -> TranscribeRequest:
    """Validate and decode one JSON line into a transcription request."""
    try:
        payload = json.loads(line)
    except json.JSONDecodeError as error:
        raise ProtocolError(f"invalid JSON request: {error}") from error
    if not isinstance(payload, dict):
        raise ProtocolError("request must be a JSON object")
    request_id = payload.get("id")
    if isinstance(request_id, bool) or not isinstance(request_id, (int, str)):
        raise ProtocolError("request.id must be a string or integer")
    encoded = payload.get("audioBase64")
    if not isinstance(encoded, str) or encoded == "":
        raise ProtocolError("request.audioBase64 must be a non-empty string")
    try:
        audio = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ProtocolError("request.audioBase64 is not valid base64") from error
    if base64.b64encode(audio).decode("ascii") != encoded:
        raise ProtocolError("request.audioBase64 must use canonical base64")
    if not audio:
        raise ProtocolError("request.audioBase64 decoded no bytes")
    return TranscribeRequest(request_id=request_id, audio=audio)


def ready_message(device: str, dtype: str, load_ms: float) -> dict[str, Any]:
    """Build the one-time ready line."""
    return {"type": "ready", "device": device, "dtype": dtype, "loadMs": round(load_ms)}


def result_message(
    request_id: int | str,
    text: str,
    language: str,
    audio_seconds: float,
    inference_seconds: float,
) -> dict[str, Any]:
    """Build a successful transcription response."""
    return {
        "id": request_id,
        "ok": True,
        "text": text,
        "language": language,
        "audioSeconds": round(audio_seconds, 3),
        "inferenceSeconds": round(inference_seconds, 3),
    }


def error_message(request_id: int | str | None, error: str) -> dict[str, Any]:
    """Build a failed transcription response."""
    return {"id": request_id, "ok": False, "error": error}
