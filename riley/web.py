"""Loopback-only Riley application. Start with python -m riley.web."""

from __future__ import annotations

import argparse
import json
import logging
import re
import secrets
import threading
import webbrowser
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from . import ollama_setup
from .backends import create_backend
from .config import Settings, SUPPORTED_LANGUAGES, is_valid_model_name
from .exceptions import RileyError
from .models import Message
from .store import ChatStore

STATIC = Path(__file__).with_name('static')
STATIC_FILES = {'/', '/app.js', '/style.css', '/astryx.css', '/extras.css', '/icon.svg'}
MIME = {'html': 'text/html', 'js': 'text/javascript', 'css': 'text/css', 'svg': 'image/svg+xml'}
CHAT_ID = re.compile(r'[A-Za-z0-9_-]{1,64}')
MAX_PROMPT = 12_000
MAX_INSTRUCTIONS = 2_000
CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
       "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
log = logging.getLogger('riley.web')


class ClientGone(Exception):
    """The browser closed the connection (for example, the user pressed Stop)."""


class AppServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, settings: Settings, store: ChatStore):
        self.settings, self.store = settings, store
        self.token = secrets.token_urlsafe(32)
        self.turn_lock = threading.Lock()   # used by the original /api/chat endpoint
        self.pull_lock = threading.Lock()   # one model download at a time
        self._chat_locks: dict[str, threading.Lock] = {}
        self._locks_guard = threading.Lock()
        super().__init__(address, Handler)

    def chat_lock(self, chat_id: str) -> threading.Lock:
        """Each conversation has its own lock, so one long reply no longer freezes the whole app."""
        with self._locks_guard:
            return self._chat_locks.setdefault(chat_id, threading.Lock())

    def forget_lock(self, chat_id: str) -> None:
        with self._locks_guard:
            self._chat_locks.pop(chat_id, None)


def split_last_turn(history: list[Message]) -> tuple[list[Message], Message | None]:
    """Remove the last question (and its reply) from history. Returns (remaining, last question)."""
    items = list(history)
    if items and items[-1].role == 'assistant':
        items.pop()
    if items and items[-1].role == 'user':
        return items[:-1], items[-1]
    return list(history), None


class Handler(BaseHTTPRequestHandler):
    server: AppServer
    server_version = 'Riley'   # do not advertise the Python version
    sys_version = ''

    def log_message(self, format, *args):
        # Do not log conversation bodies or tokens.
        log.debug(format, *args)

    # ---------- responses ----------
    def _security_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        self.send_header('Permissions-Policy', 'camera=(), geolocation=(), payment=(), usb=()')
        self.send_header('Content-Security-Policy', CSP)

    def send(self, status, value, mime='application/json; charset=utf-8', head_only=False):
        data = json.dumps(value, ensure_ascii=False).encode() if mime.startswith('application/json') else value
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self._security_headers()
        self.end_headers()
        if not head_only:
            self.wfile.write(data)

    def start_stream(self):
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
        self.send_header('Connection', 'close')
        self.send_header('X-Accel-Buffering', 'no')
        self._security_headers()
        self.end_headers()
        self.close_connection = True

    def emit(self, event: dict):
        try:
            self.wfile.write((json.dumps(event, ensure_ascii=False) + '\n').encode())
            self.wfile.flush()
        except OSError as exc:   # BrokenPipe, ConnectionReset, ConnectionAborted (Windows)
            raise ClientGone() from exc

    def safe_emit(self, event: dict):
        try:
            self.emit(event)
        except ClientGone:
            pass

    # ---------- request checks ----------
    def allowed(self):
        expected = f'127.0.0.1:{self.server.server_port}'
        if self.headers.get('Host') != expected:
            self.send(403, {'error': 'Open Riley using its 127.0.0.1 address.'})
            return False
        origin = self.headers.get('Origin')
        if origin and origin != f'http://{expected}':
            self.send(403, {'error': 'Cross-origin request blocked.'})
            return False
        # Browsers send this on every fetch; reject requests another site triggered.
        if self.headers.get('Sec-Fetch-Site') not in (None, 'same-origin', 'none'):
            self.send(403, {'error': 'Cross-site request blocked.'})
            return False
        return True

    @staticmethod
    def chat_id_from(body) -> str:
        chat_id = body.get('chat_id', '')
        if not isinstance(chat_id, str) or not chat_id.strip():
            raise ValueError('Select or create a conversation first.')
        if not CHAT_ID.fullmatch(chat_id):
            raise KeyError('Conversation not found')
        return chat_id

    @staticmethod
    def prompt_from(prompt) -> str:
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > MAX_PROMPT:
            raise ValueError('Enter a message between 1 and 12,000 characters.')
        return prompt.strip()

    def chat_settings(self, body):
        config = replace(self.server.settings, language=body.get('language', self.server.settings.language),
                         backend=body.get('backend', self.server.settings.backend),
                         ollama_model=body.get('model', self.server.settings.ollama_model))
        if not all(isinstance(v, str) for v in (config.language, config.backend, config.ollama_model)):
            raise ValueError('Invalid chat settings.')
        config.validate()
        instructions = body.get('instructions', '')
        if not isinstance(instructions, str) or len(instructions) > MAX_INSTRUCTIONS:
            raise ValueError('Custom instructions must be text of at most 2,000 characters.')
        return config, instructions

    # ---------- GET ----------
    def _serve_get(self, head_only=False):
        if not self.allowed():
            return
        url = urlparse(self.path)
        path = url.path
        if path == '/api/state':
            self.send(200, {'token': self.server.token, 'chats': self.server.store.list(),
                            'language': self.server.settings.language, 'backend': self.server.settings.backend,
                            'model': self.server.settings.ollama_model,
                            'languages': sorted(SUPPORTED_LANGUAGES)}, head_only=head_only)
        elif path == '/api/search':
            query = parse_qs(url.query).get('q', [''])[0][:200]
            self.send(200, {'results': self.server.store.search(query)}, head_only=head_only)
        elif path == '/api/ollama/status':
            self.send(200, ollama_setup.status(self.server.settings.ollama_url), head_only=head_only)
        elif path.startswith('/api/chats/'):
            chat_id = unquote(path.removeprefix('/api/chats/'))
            if not chat_id or not CHAT_ID.fullmatch(chat_id):
                self.send(404, {'error': 'Conversation not found.'}, head_only=head_only)
                return
            try:
                messages = self.server.store.messages(chat_id)
                self.send(200, {'messages': [m.to_dict() for m in messages]}, head_only=head_only)
            except KeyError:
                self.send(404, {'error': 'Conversation not found.'}, head_only=head_only)
        elif path in STATIC_FILES:
            name = 'index.html' if path == '/' else path[1:]
            self.send(200, (STATIC / name).read_bytes(), MIME[name.rsplit('.', 1)[1]] + '; charset=utf-8', head_only=head_only)
        else:
            self.send(404, {'error': 'Not found.'}, head_only=head_only)

    def do_GET(self):
        self._serve_get(head_only=False)

    def do_HEAD(self):
        self._serve_get(head_only=True)

    # ---------- POST ----------
    def do_POST(self):
        if not self.allowed():
            return
        if not secrets.compare_digest(self.headers.get('X-Riley-Token', ''), self.server.token):
            self.send(403, {'error': 'Session expired. Reload Riley.'})
            return
        path = urlparse(self.path).path
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 65_536:
                raise ValueError('Request is empty or too large.')
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError('Expected a JSON object.')
            if path == '/api/chats':
                self.send(201, self.server.store.create())
            elif path == '/api/delete':
                self.delete_chat(body)
            elif path == '/api/rename':
                chat_id = self.chat_id_from(body)
                title = body.get('title')
                if not isinstance(title, str):
                    raise ValueError('Enter a name for this conversation.')
                self.server.store.rename(chat_id, title)
                self.send(200, {'chats': self.server.store.list()})
            elif path == '/api/pin':
                chat_id = self.chat_id_from(body)
                self.server.store.set_pinned(chat_id, body.get('pinned') is True)
                self.send(200, {'chats': self.server.store.list()})
            elif path == '/api/chat':
                self.chat(body)
            elif path == '/api/chat/stream':
                self.chat_stream(body)
            elif path == '/api/ollama/pull':
                self.pull_model(body)
            else:
                self.send(404, {'error': 'Not found.'})
        except KeyError:
            self.send(404, {'error': 'Conversation not found.'})
        except (ValueError, TypeError, RileyError) as exc:
            self.send(400, {'error': str(exc)})
        except ClientGone:
            pass
        except Exception:
            log.exception('Request failed')
            try:
                self.send(500, {'error': 'Riley could not save or complete this request. Please try again.'})
            except OSError:
                pass

    def delete_chat(self, body):
        chat_id = self.chat_id_from(body)
        lock = self.server.chat_lock(chat_id)
        if not lock.acquire(blocking=False):
            self.send(409, {'error': 'Riley is still replying in this conversation. Stop the reply first.'})
            return
        try:
            self.server.store.delete(chat_id)
        finally:
            lock.release()
        self.server.forget_lock(chat_id)
        self.send(200, {'ok': True})

    def chat(self, body):
        """Original one-shot endpoint, kept for the CLI, tests and older pages."""
        prompt = self.prompt_from(body.get('prompt'))
        chat_id = self.chat_id_from(body)
        config, instructions = self.chat_settings(body)
        lock = self.server.chat_lock(chat_id)
        if not self.server.turn_lock.acquire(blocking=False):
            self.send(409, {'error': 'Riley is finishing another response. Please try again.'})
            return
        try:
            if not lock.acquire(blocking=False):
                self.send(409, {'error': 'Riley is finishing another response. Please try again.'})
                return
            try:
                history = self.server.store.messages(chat_id)
                message = Message(role='user', content=prompt, language=config.language)
                try:
                    response = create_backend(config.backend, config, instructions).generate([*history[-39:], message], config.language)
                except RileyError as exc:
                    self.send(502, {'error': str(exc)})
                    return
                if not isinstance(response, str) or not response.strip():
                    self.send(502, {'error': 'The model returned an empty response. Please try again.'})
                    return
                reply = Message(role='assistant', content=response, language=config.language)
                self.server.store.append_turn(chat_id, message, reply)
                self.send(200, {'messages': [message.to_dict(), reply.to_dict()], 'chats': self.server.store.list()})
            finally:
                lock.release()
        finally:
            self.server.turn_lock.release()

    def chat_stream(self, body):
        """Stream the reply as newline-delimited JSON events: start, delta..., done | error."""
        chat_id = self.chat_id_from(body)
        config, instructions = self.chat_settings(body)
        replace_last = body.get('replace_last') is True
        prompt = body.get('prompt')
        lock = self.server.chat_lock(chat_id)
        if not lock.acquire(blocking=False):
            self.send(409, {'error': 'Riley is still replying in this conversation.'})
            return
        try:
            history = self.server.store.messages(chat_id)
            if replace_last:
                history, previous = split_last_turn(history)
                if previous is None:
                    raise ValueError('There is no message to regenerate yet.')
                if prompt is None:
                    prompt = previous.content
            message = Message(role='user', content=self.prompt_from(prompt), language=config.language)
            chunks = create_backend(config.backend, config, instructions).stream([*history[-39:], message], config.language)
            # Wait for the first piece before replying, so connection problems become a normal error message.
            try:
                first = next(chunks, '')
            except RileyError as exc:
                self.send(502, {'error': str(exc)})
                return
            parts, stopped, error = [], False, None
            self.start_stream()
            try:
                self.emit({'type': 'start', 'user': message.to_dict()})
                if first:
                    parts.append(first)
                    self.emit({'type': 'delta', 'text': first})
                for piece in chunks:
                    parts.append(piece)
                    self.emit({'type': 'delta', 'text': piece})
            except ClientGone:
                stopped = True
            except RileyError as exc:
                error = str(exc)
            finally:
                chunks.close()
            text = ''.join(parts).strip()
            if not text:
                if not stopped:
                    self.safe_emit({'type': 'error', 'error': error or 'The model returned an empty response. Please try again.'})
                return
            # Save what the user saw, even if they stopped early.
            reply = Message(role='assistant', content=text, language=config.language)
            self.server.store.append_turn(chat_id, message, reply, replace_last=replace_last)
            if not stopped:
                self.safe_emit({'type': 'done', 'reply': reply.to_dict(), 'error': error, 'chats': self.server.store.list()})
        finally:
            lock.release()

    def pull_model(self, body):
        model = body.get('model')
        if not is_valid_model_name(model):
            raise ValueError('Enter a valid model name, for example llama3.2')
        if not self.server.pull_lock.acquire(blocking=False):
            self.send(409, {'error': 'Another model is already downloading.'})
            return
        try:
            updates = ollama_setup.pull(self.server.settings.ollama_url, model)
            try:
                first = next(updates, None)
            except RileyError as exc:
                self.send(502, {'error': str(exc)})
                return
            self.start_stream()
            try:
                if first:
                    self.emit({'type': 'progress', **first})
                for update in updates:
                    self.emit({'type': 'progress', **update})
                self.emit({'type': 'done', 'model': model})
            except ClientGone:
                pass
            except RileyError as exc:
                self.safe_emit({'type': 'error', 'error': str(exc)})
            finally:
                updates.close()
        finally:
            self.server.pull_lock.release()


def main():
    parser = argparse.ArgumentParser(description='RILEY by NovaForge — local desktop web app')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args()
    try:
        settings = Settings.from_env()
        server = AppServer(('127.0.0.1', args.port), settings, ChatStore(settings.history_file.parent / 'chats.db'))
    except (OSError, ValueError, RileyError) as exc:
        print(f'Could not start Riley: {exc}. If the port is busy, use --port 8766.')
        return 1
    address = f'http://127.0.0.1:{server.server_port}'
    print(f'RILEY by NovaForge is ready: {address}\nKeep this window open. Press Ctrl+C to stop.')
    if not args.no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(address)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
