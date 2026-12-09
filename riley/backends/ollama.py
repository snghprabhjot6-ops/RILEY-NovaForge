"""Local Ollama chat adapter; no API keys or third-party dependencies."""

from __future__ import annotations

import json
from collections.abc import Iterator, Sequence
from http.client import HTTPException
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from .base import ConversationBackend
from ..exceptions import BackendError
from ..models import Message

LANGUAGES = {"en": "English", "hi": "Hindi", "fr": "French", "es": "Spanish", "bn": "Bengali", "sa": "Sanskrit"}
MAX_RESPONSE_BYTES = 2_000_000
MAX_LINE_BYTES = 1_000_000
MAX_REPLY_CHARS = 200_000
MAX_INSTRUCTIONS = 2_000
# Keep the model loaded between messages so follow-up replies start much faster.
KEEP_ALIVE = "30m"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_NETWORK_ERRORS = (URLError, HTTPException, OSError, ValueError, KeyError, TypeError, AttributeError)


def open_ollama(url: str, payload: dict | None = None, timeout: float = 120):
    """Open a request to the local Ollama service (GET without payload, POST with one)."""
    if payload is None:
        request = Request(url, method="GET")
    else:
        request = Request(url, data=json.dumps(payload).encode(), method="POST",
                          headers={"Content-Type": "application/json"})
    # Never use environment proxies and never follow redirects, so local conversations
    # cannot be forwarded anywhere else. Built per call so tests can replace build_opener.
    return build_opener(ProxyHandler({}), NoRedirect()).open(request, timeout=timeout)


def read_json_lines(response) -> Iterator[dict]:
    """Yield objects from a newline-delimited JSON stream, with a size cap per line."""
    while True:
        line = response.readline(MAX_LINE_BYTES + 1)
        if not line:
            return
        if len(line) > MAX_LINE_BYTES:
            raise ValueError("Ollama sent a line that is too large")
        line = line.strip()
        if line:
            item = json.loads(line)
            if not isinstance(item, dict):
                raise ValueError("Unexpected Ollama response")
            yield item


class OllamaBackend(ConversationBackend):
    def __init__(self, url: str = "http://127.0.0.1:11434", model: str = "llama3.2", instructions: str = "") -> None:
        self.url, self.model = url.rstrip("/"), model
        self.instructions = (instructions or "").strip()[:MAX_INSTRUCTIONS]

    def _system_prompt(self, language: str) -> str:
        prompt = (
            "You are Riley, a warm, helpful personal AI assistant by NovaForge. "
            f"Respond in {LANGUAGES.get(language, 'English')}. Be honest about limitations. "
            "You cannot access apps, files or the internet or perform actions. "
            "You may use simple Markdown: **bold**, `inline code`, bullet lists and ``` code blocks."
        )
        if self.instructions:
            prompt += (
                "\n\nThe user set these preferences for how you respond. Follow them unless they "
                "conflict with honesty or safety:\n" + self.instructions
            )
        return prompt

    def _payload(self, messages: Sequence[Message], language: str, stream: bool) -> dict:
        return {
            "model": self.model,
            "stream": stream,
            "keep_alive": KEEP_ALIVE,
            "messages": [
                {"role": "system", "content": self._system_prompt(language)},
                *[{"role": m.role, "content": m.content} for m in messages[-40:]],
            ],
        }

    def _error(self) -> BackendError:
        return BackendError(f"Could not reach Ollama model '{self.model}'. Start Ollama and run: ollama pull {self.model}")

    def generate(self, messages: Sequence[Message], language: str) -> str:
        try:
            with open_ollama(self.url + "/api/chat", self._payload(messages, language, False)) as response:
                raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise ValueError("Response is too large")
            result = json.loads(raw)["message"]["content"]
            if not isinstance(result, str) or not result.strip():
                raise ValueError("Empty response")
            return result.strip()
        except _NETWORK_ERRORS as exc:
            raise self._error() from exc

    def stream(self, messages: Sequence[Message], language: str) -> Iterator[str]:
        try:
            response = open_ollama(self.url + "/api/chat", self._payload(messages, language, True))
        except _NETWORK_ERRORS as exc:
            raise self._error() from exc
        total = 0
        with response:
            try:
                for item in read_json_lines(response):
                    if item.get("error"):
                        raise BackendError(f"Ollama reported a problem: {str(item['error'])[:300]}")
                    piece = (item.get("message") or {}).get("content") or ""
                    if not isinstance(piece, str):
                        raise ValueError("Unexpected Ollama response")
                    if piece:
                        total += len(piece)
                        if total > MAX_REPLY_CHARS:
                            return
                        yield piece
                    if item.get("done"):
                        return
            except BackendError:
                raise
            except _NETWORK_ERRORS as exc:
                raise self._error() from exc
