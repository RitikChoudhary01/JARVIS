"""Incremental speakable phrase buffer for streaming LLM -> TTS."""

from __future__ import annotations

import re

_MARKDOWN_BOLD = re.compile(r"\*\*(.*?)\*\*")
_MARKDOWN_ITALIC = re.compile(r"\*(.*?)\*")
_MARKDOWN_LINK = re.compile(r"\[(.*?)\]\((.*?)\)")
_MARKDOWN_HEADING = re.compile(r"(?m)^#{1,6}\s*")
_URL_RE = re.compile(r"https?://\S+")
_SENTENCE_END_RE = re.compile(r"^([\s\S]*?[.!?।\u0965])(?:\s+|$)")
_CLAUSE_END_RE = re.compile(r"^([\s\S]{14,}?[,;:—–])(?:\s+|$)")


def clean_for_speech(text: str) -> str:
    """Strip markdown syntax and URLs so TTS receives natural spoken words."""
    t = _MARKDOWN_LINK.sub(r"\1", text)
    t = _MARKDOWN_BOLD.sub(r"\1", t)
    t = _MARKDOWN_ITALIC.sub(r"\1", t)
    t = _MARKDOWN_HEADING.sub("", t)
    t = _URL_RE.sub("", t)
    t = t.replace("`", "").replace("~", " ").replace("|", " ")
    return re.sub(r"\s+", " ", t).strip()


class TextStreamBuffer:
    """Buffers streamed LLM tokens and emits complete speakable clauses/sentences."""

    def __init__(
        self,
        *,
        first_chunk_min_chars: int = 6,
        first_clause_min_chars: int = 16,
        first_word_flush_chars: int = 34,
        next_chunk_min_chars: int = 18,
    ) -> None:
        self.first_chunk_min_chars = first_chunk_min_chars
        self.first_clause_min_chars = first_clause_min_chars
        self.first_word_flush_chars = first_word_flush_chars
        self.next_chunk_min_chars = next_chunk_min_chars
        self._buf = ""
        self._emitted_count = 0

    def push(self, token: str) -> list[str]:
        """Feed a streamed token and return zero or more ready-to-speak phrases."""
        if not token:
            return []
        self._buf += token
        return self._drain(final=False)

    def flush(self) -> list[str]:
        """Flush any remaining buffered text at end of LLM generation."""
        return self._drain(final=True)

    def reset(self) -> None:
        self._buf = ""
        self._emitted_count = 0

    def _drain(self, *, final: bool) -> list[str]:
        phrases: list[str] = []
        while self._buf:
            m = _SENTENCE_END_RE.match(self._buf)
            if m:
                candidate = clean_for_speech(m.group(1))
                min_len = self.first_chunk_min_chars if self._emitted_count == 0 else self.next_chunk_min_chars
                if len(candidate) >= min_len or final:
                    self._buf = self._buf[m.end() :]
                    if candidate and any(ch.isalnum() for ch in candidate):
                        self._emitted_count += 1
                        phrases.append(candidate)
                    continue
                break

            # On the very first phrase, allow a crisp clause break or early word-boundary flush
            if self._emitted_count == 0 and len(self._buf) >= self.first_clause_min_chars:
                cm = _CLAUSE_END_RE.match(self._buf)
                if cm:
                    candidate = clean_for_speech(cm.group(1))
                    self._buf = self._buf[cm.end() :]
                    if candidate and any(ch.isalnum() for ch in candidate):
                        self._emitted_count += 1
                        phrases.append(candidate)
                    continue
                if len(self._buf) >= self.first_word_flush_chars:
                    cut = self._buf.rfind(" ", 20, len(self._buf))
                    if cut >= 20:
                        candidate = clean_for_speech(self._buf[:cut])
                        self._buf = self._buf[cut + 1 :]
                        if candidate and any(ch.isalnum() for ch in candidate):
                            self._emitted_count += 1
                            phrases.append(candidate)
                        continue

            if final:
                rem = clean_for_speech(self._buf)
                self._buf = ""
                if rem and any(ch.isalnum() for ch in rem):
                    self._emitted_count += 1
                    phrases.append(rem)
            break
        return phrases
