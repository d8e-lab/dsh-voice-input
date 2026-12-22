"""Tests for the worker protocol and argument parsing without model dependencies."""

from __future__ import annotations

import base64
import json

import pytest

from dsh_voice_input_worker.protocol import (
    ProtocolError,
    error_message,
    parse_request,
    ready_message,
    result_message,
)
from dsh_voice_input_worker.worker import parse_args, resolve_language


def encoded(payload: bytes) -> str:
    return base64.b64encode(payload).decode("ascii")


def test_parse_request_decodes_canonical_base64() -> None:
    request = parse_request(json.dumps({"id": 7, "audioBase64": encoded(b"wav-bytes")}))
    assert request.request_id == 7
    assert request.audio == b"wav-bytes"


@pytest.mark.parametrize(
    ("line", "message"),
    [
        ("not json", "invalid JSON request"),
        ("[]", "request must be a JSON object"),
        ('{"id":true,"audioBase64":"AAAA"}', "request.id must be a string or integer"),
        ('{"id":1}', "request.audioBase64 must be a non-empty string"),
        ('{"id":1,"audioBase64":"!!!"}', "request.audioBase64 is not valid base64"),
        ('{"id":1,"audioBase64":"AB=="}', "request.audioBase64 must use canonical base64"),
    ],
)
def test_parse_request_rejects_invalid_requests(line: str, message: str) -> None:
    with pytest.raises(ProtocolError, match=message):
        parse_request(line)


def test_message_builders() -> None:
    assert ready_message("cuda:0", "bf16", 1234.4) == {
        "type": "ready",
        "device": "cuda:0",
        "dtype": "bf16",
        "loadMs": 1234,
    }
    assert result_message(3, "你好", "Chinese", 2.3456, 0.1234) == {
        "id": 3,
        "ok": True,
        "text": "你好",
        "language": "Chinese",
        "audioSeconds": 2.346,
        "inferenceSeconds": 0.123,
    }
    assert error_message(3, "boom") == {"id": 3, "ok": False, "error": "boom"}


def test_parse_args_and_language_defaults() -> None:
    args = parse_args(["--model", "/models/qwen"])
    assert args.model == "/models/qwen"
    assert args.device == "auto"
    assert args.dtype == "auto"
    assert args.language == "auto"
    assert args.threads == 0
    assert args.max_new_tokens == 512
    assert resolve_language("auto") is None
    assert resolve_language("") is None
    assert resolve_language("Chinese") == "Chinese"
