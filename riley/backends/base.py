from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Iterator, Sequence

from ..models import Message


class ConversationBackend(ABC):
    """Interface implemented by every Riley conversation backend."""

    @abstractmethod
    def generate(self, messages: Sequence[Message], language: str) -> str:
        """Return an assistant response for the supplied conversation."""

    def stream(self, messages: Sequence[Message], language: str) -> Iterator[str]:
        """Yield the response in pieces. Backends that cannot stream return it in one piece."""
        yield self.generate(messages, language)
