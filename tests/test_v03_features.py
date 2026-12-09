"""Tests for search, pinning, renaming and regenerate support added in v0.3."""

from riley.models import Message
from riley.store import ChatStore
from riley.web import split_last_turn
from riley.config import is_valid_model_name


def make_store(tmp_path):
    return ChatStore(tmp_path / "chats.db")


def turn(store, chat_id, question, answer):
    store.append_turn(chat_id, Message(role="user", content=question), Message(role="assistant", content=answer))


def test_rename_and_pin_move_chat_to_top(tmp_path):
    store = make_store(tmp_path)
    first = store.create()
    store.create()
    store.rename(first["id"], "  My   plans  ")
    store.set_pinned(first["id"], True)
    chats = store.list()
    assert chats[0]["id"] == first["id"]
    assert chats[0]["title"] == "My plans"
    assert chats[0]["pinned"] is True


def test_search_finds_titles_and_message_text(tmp_path):
    store = make_store(tmp_path)
    chat = store.create()
    turn(store, chat["id"], "Plan a trip to Jaipur", "Visit Amber Fort in the morning.")
    other = store.create()
    turn(store, other["id"], "Hello", "Hi there")
    results = store.search("amber")
    assert [r["id"] for r in results] == [chat["id"]]
    assert "Amber" in results[0]["snippet"]
    assert store.search("100%") == []  # LIKE wildcards are treated as text


def test_replace_last_turn(tmp_path):
    store = make_store(tmp_path)
    chat = store.create()
    turn(store, chat["id"], "one", "first answer")
    turn(store, chat["id"], "two", "old answer")
    store.append_turn(chat["id"], Message(role="user", content="two, edited"),
                      Message(role="assistant", content="new answer"), replace_last=True)
    contents = [m.content for m in store.messages(chat["id"])]
    assert contents == ["one", "first answer", "two, edited", "new answer"]


def test_split_last_turn():
    history = [Message(role="user", content="a"), Message(role="assistant", content="b"),
               Message(role="user", content="c"), Message(role="assistant", content="d")]
    remaining, last = split_last_turn(history)
    assert last.content == "c"
    assert [m.content for m in remaining] == ["a", "b"]
    assert split_last_turn([]) == ([], None)


def test_model_names_are_restricted():
    assert is_valid_model_name("llama3.2")
    assert is_valid_model_name("library/qwen2.5:3b")
    assert not is_valid_model_name("llama3.2; rm -rf /")
    assert not is_valid_model_name("../etc")
    assert not is_valid_model_name("")
