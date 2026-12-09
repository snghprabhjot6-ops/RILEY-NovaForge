from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover - optional fallback in minimal environments
    def load_dotenv(*_args: object, **_kwargs: object) -> bool:
        return False

from .exceptions import ConfigurationError

SUPPORTED_LANGUAGES = {
    "en": "en-US",
    "hi": "hi-IN",
    "fr": "fr-FR",
    "bn": "bn-BD",
    "sa": "sa-IN",
    "es": "es-ES",
}

# Ollama model names look like "llama3.2", "llama3.2:1b" or "library/qwen2.5:3b".
# Only these characters are allowed, so a model name can never smuggle in other text.
MODEL_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}")


def is_valid_model_name(name: object) -> bool:
    return isinstance(name, str) and bool(MODEL_NAME.fullmatch(name)) and ".." not in name


def _as_bool(value: str | None, default: bool) -> bool:
    if value is None:
        return default
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise ConfigurationError(f"Expected a boolean value, received: {value!r}")


@dataclass(frozen=True, slots=True)
class Settings:
    backend: str = "local"
    ollama_url: str = "http://127.0.0.1:11434"
    ollama_model: str = "llama3.2"
    language: str = "en"
    voice_enabled: bool = True
    voice_name: str = "Samantha"
    speech_engine: str = "sphinx"
    history_file: Path = Path(".riley/history.json")
    log_level: str = "INFO"

    @classmethod
    def from_env(cls, env_file: str | Path | None = None) -> "Settings":
        if env_file is not None:
            load_dotenv(dotenv_path=env_file, override=False)
        else:
            load_dotenv(override=False)
        settings = cls(
            backend=os.getenv("RILEY_BACKEND", "local").strip().lower(),
            ollama_url=os.getenv("RILEY_OLLAMA_URL", "http://127.0.0.1:11434").strip().rstrip("/"),
            ollama_model=os.getenv("RILEY_OLLAMA_MODEL", "llama3.2").strip(),
            language=os.getenv("RILEY_LANGUAGE", "en").strip().lower(),
            voice_enabled=_as_bool(os.getenv("RILEY_VOICE_ENABLED"), True),
            voice_name=os.getenv("RILEY_VOICE_NAME", "Samantha").strip(),
            speech_engine=os.getenv("RILEY_SPEECH_ENGINE", "sphinx").strip().lower(),
            history_file=Path(os.getenv("RILEY_HISTORY_FILE", ".riley/history.json")).expanduser(),
            log_level=os.getenv("RILEY_LOG_LEVEL", "INFO").strip().upper(),
        )
        settings.validate()
        return settings

    def validate(self) -> None:
        if self.backend not in {"local", "echo", "ollama"}:
            raise ConfigurationError("RILEY_BACKEND must be 'local', 'echo', or 'ollama'")
        url = urlparse(self.ollama_url)
        try:
            _ = url.port
        except ValueError as exc:
            raise ConfigurationError("RILEY_OLLAMA_URL has an invalid port") from exc
        if url.scheme != "http" or url.hostname not in {"127.0.0.1", "localhost", "::1"} or url.username or url.password or url.query or url.fragment or url.path not in {"", "/"}:
            raise ConfigurationError("RILEY_OLLAMA_URL must be a local HTTP Ollama address")
        if not is_valid_model_name(self.ollama_model):
            raise ConfigurationError("Set a valid RILEY_OLLAMA_MODEL (letters, numbers and . _ : / - only)")
        if self.language not in SUPPORTED_LANGUAGES:
            supported = ", ".join(sorted(SUPPORTED_LANGUAGES))
            raise ConfigurationError(f"Unsupported language {self.language!r}. Choose: {supported}")
        if self.speech_engine not in {"sphinx", "google"}:
            raise ConfigurationError("RILEY_SPEECH_ENGINE must be 'sphinx' or 'google'")
        if self.log_level not in {"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"}:
            raise ConfigurationError("RILEY_LOG_LEVEL is not valid")
