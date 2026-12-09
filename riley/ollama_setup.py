"""Helpers for the in-app Ollama setup wizard: check the service, list models, download models."""

from __future__ import annotations

import json
from collections.abc import Iterator

from .backends.ollama import _NETWORK_ERRORS, open_ollama, read_json_lines
from .config import is_valid_model_name
from .exceptions import BackendError


def status(url: str) -> dict:
    """Report whether Ollama is running and which models are installed. Never raises."""
    result = {"running": False, "version": None, "models": []}
    try:
        with open_ollama(url + "/api/version", timeout=3) as response:
            result["version"] = str(json.loads(response.read(10_000)).get("version", ""))[:40] or None
        result["running"] = True
        with open_ollama(url + "/api/tags", timeout=5) as response:
            data = json.loads(response.read(2_000_000))
        for item in data.get("models", [])[:200]:
            name = item.get("name") or item.get("model")
            if is_valid_model_name(name):
                size = item.get("size")
                result["models"].append({"name": name, "size": size if isinstance(size, int) else None})
    except _NETWORK_ERRORS:
        pass
    return result


def pull(url: str, model: str) -> Iterator[dict]:
    """Download a model, yielding progress updates: {status, total, completed}."""
    if not is_valid_model_name(model):
        raise BackendError("That model name is not valid.")
    try:
        # "model" is the current field name; "name" keeps older Ollama versions working.
        response = open_ollama(url + "/api/pull", {"model": model, "name": model, "stream": True}, timeout=600)
    except _NETWORK_ERRORS as exc:
        raise BackendError("Ollama is not running. Install it from ollama.com, open it, then try again.") from exc
    with response:
        try:
            for item in read_json_lines(response):
                if item.get("error"):
                    raise BackendError(f"Download failed: {str(item['error'])[:300]}")
                total, completed = item.get("total"), item.get("completed")
                yield {
                    "status": str(item.get("status", ""))[:120],
                    "total": total if isinstance(total, int) else None,
                    "completed": completed if isinstance(completed, int) else None,
                }
        except BackendError:
            raise
        except _NETWORK_ERRORS as exc:
            raise BackendError("The download stopped unexpectedly. Check your connection and try again.") from exc
