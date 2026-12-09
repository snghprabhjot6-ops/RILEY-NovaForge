"use strict";

/* Riley · NovaForge — browser app. No build step, no external scripts. */

const $ = (id) => document.getElementById(id);
const SVG_NS = "http://www.w3.org/2000/svg";
const locales = { en: "en-US", hi: "hi-IN", fr: "fr-FR", es: "es-ES", bn: "bn-BD", sa: "sa-IN" };

const ICON_PATHS = {
  chat: ["M3 4.25A1.75 1.75 0 0 1 4.75 2.5h6.5A1.75 1.75 0 0 1 13 4.25v5.5a1.75 1.75 0 0 1-1.75 1.75H6.5L3.5 13.75V11.5A1.75 1.75 0 0 1 3 10.25Z"],
  pin: ["M9.75 2.5 13.5 6.25l-2 .75-2.25 2.25.25 2.75-1 1L3.75 8.25l1-1 2.75.25L9.75 5.25Z", "m5.75 10.25-3.25 3.25"],
  copy: ["M5.5 5.5v-2a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2", "M3.5 5.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"],
  check: ["M3.5 8.5 6.5 11.5 12.5 4.75"],
  volume: ["M3 6.5h2.5L9 3.5v9L5.5 9.5H3a.75.75 0 0 1-.75-.75v-1.5A.75.75 0 0 1 3 6.5Z", "M11.5 5.75a3.25 3.25 0 0 1 0 4.5"],
  refresh: ["M12.75 5.5A5 5 0 1 0 13 9", "M13 2.75V5.5h-2.75"],
  edit: ["M10.5 2.75 13.25 5.5 6 12.75H3.25V10Z", "m9 4.25 2.75 2.75"],
};

function createSvgIcon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" }))
    svg.setAttribute(k, v);
  for (const d of ICON_PATHS[name] || []) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function createAstryxButton({ label, variant = "ghost", size = "sm", icon = null, fullWidth = false, className = "", title = "", ariaLabel = "" } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className ? `astryx-button ${className}` : "astryx-button";
  button.dataset.astryxComponent = "button";
  button.dataset.variant = variant;
  button.dataset.size = size;
  if (fullWidth) button.dataset.width = "full";
  if (title) button.title = title;
  if (ariaLabel) button.setAttribute("aria-label", ariaLabel);
  const content = document.createElement("span");
  content.className = "astryx-button-content";
  if (icon) {
    const slot = document.createElement("span");
    slot.className = "astryx-button-icon";
    slot.setAttribute("aria-hidden", "true");
    slot.append(createSvgIcon(icon));
    content.append(slot);
  }
  const labelEl = document.createElement("span");
  labelEl.className = "astryx-button-label";
  labelEl.textContent = label;
  content.append(labelEl);
  button.append(content);
  return { button, labelEl };
}

function setButtonLabel(button, text) {
  const label = button.querySelector(".astryx-button-label");
  if (label) label.textContent = text;
  else button.textContent = text;
}

/* ---------- state ---------- */
let token = "",
  chats = [],
  active = null,
  messages = [],
  busy = false,
  streaming = null, // { controller } while a reply is arriving
  editing = false, // true when the composer holds an edited copy of the last question
  recognition = null,
  voiceOn = false,
  searchQuery = "",
  searchResults = [],
  searchTimer = null;

let prefs = {};
try {
  prefs = JSON.parse(localStorage.getItem("riley.preferences") || "{}");
} catch {
  /* Storage may be disabled. */
}
if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) prefs = {};

function savePrefs() {
  try {
    localStorage.setItem("riley.preferences", JSON.stringify(prefs));
  } catch {
    /* The session still works. */
  }
}

function applyAppearance() {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme === "light" ? "light" : "dark";
  root.dataset.replyFont = ["serif", "serif-all", "sans"].includes(prefs.replyFont) ? prefs.replyFont : "serif";
  root.dataset.textSize = ["small", "medium", "large"].includes(prefs.textSize) ? prefs.textSize : "medium";
}
applyAppearance();

let noticeTimer = null;
function notice(text = "", { timeout = 0 } = {}) {
  clearTimeout(noticeTimer);
  $("notice").textContent = text;
  $("notice").hidden = !text;
  if (text && timeout) noticeTimer = setTimeout(() => notice(), timeout);
}

/* ---------- server calls ---------- */
async function api(path, body) {
  const options = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", "X-Riley-Token": token }, body: JSON.stringify(body) };
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error("Riley is disconnected. Check that the launcher window is still open, then reload.");
  }
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

/** POST and read newline-delimited JSON events as they arrive. */
async function streamApi(path, body, onEvent, signal) {
  let response;
  try {
    response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Riley-Token": token }, body: JSON.stringify(body), signal });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("Riley is disconnected. Check that the launcher window is still open, then reload.");
  }
  if (!response.ok) {
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    throw new Error(data.error || "Something went wrong. Please try again.");
  }
  // Older browsers and test environments without streaming: read the whole reply at once.
  if (!response.body || typeof response.body.getReader !== "function" || typeof TextDecoder === "undefined") {
    const text = await response.text();
    for (const line of text.split("\n")) if (line.trim()) onEvent(JSON.parse(line));
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) onEvent(JSON.parse(line));
    }
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer));
}

/* ---------- header & labels ---------- */
function modeLabel() {
  const engine = prefs.backend || "local";
  $("mode-label").textContent = engine === "ollama" ? `Ollama · ${prefs.model || "llama3.2"}` : engine === "echo" ? "Echo · testing" : "Built-in · offline";
  $("capability-note").textContent =
    engine === "ollama" ? "Local AI can make mistakes. Verify important details." : engine === "echo" ? "Echo mode repeats your message for testing." : "Built-in mode handles greetings, time, date, and arithmetic.";
}

function activeChat() {
  return chats.find((c) => c.id === active) || null;
}

function renderHeader() {
  const chat = activeChat();
  $("chat-title").textContent = chat ? chat.title : "Riley";
  document.title = chat && messages.length ? `${chat.title} · Riley` : "Riley · NovaForge";
  const pinned = Boolean(chat && chat.pinned);
  $("pin").setAttribute("aria-pressed", String(pinned));
  $("pin").dataset.isPressed = String(pinned);
  $("pin").title = pinned ? "Unpin conversation" : "Pin conversation";
  for (const id of ["pin", "rename", "delete"]) $(id).disabled = busy || !chat;
  for (const id of ["export", "export-md"]) $(id).disabled = busy || !messages.length;
}

/* ---------- sidebar ---------- */
function renderChats() {
  const list = $("chat-list");
  list.replaceChildren();
  const searching = Boolean(searchQuery);
  const items = searching ? searchResults : chats;
  $("list-label").textContent = searching ? `Results for “${searchQuery}”` : "Conversations";
  if (!items.length) {
    const p = document.createElement("p");
    p.className = "empty-list";
    p.textContent = searching ? "No conversations match your search." : "Your conversations will appear here.";
    list.append(p);
  }
  let shownPinnedHeader = false,
    shownRecentHeader = false;
  const anyPinned = !searching && items.some((c) => c.pinned);
  for (const c of items) {
    if (anyPinned && c.pinned && !shownPinnedHeader) {
      list.append(groupLabel("Pinned"));
      shownPinnedHeader = true;
    }
    if (anyPinned && !c.pinned && !shownRecentHeader) {
      list.append(groupLabel("Recent"));
      shownRecentHeader = true;
    }
    const isSelected = c.id === active;
    const { button, labelEl } = createAstryxButton({
      label: c.title,
      variant: "ghost",
      size: "md",
      icon: c.pinned ? "pin" : "chat",
      fullWidth: true,
      className: isSelected ? "chat-item active" : "chat-item",
      title: c.title,
      ariaLabel: `Open conversation: ${c.title}`,
    });
    if (searching && c.snippet) {
      button.classList.add("has-snippet");
      const snip = document.createElement("small");
      snip.className = "chat-snippet";
      snip.textContent = c.snippet;
      labelEl.after(snip);
    }
    button.disabled = busy;
    if (isSelected) {
      button.dataset.selected = "true";
      button.setAttribute("aria-current", "true");
    }
    button.addEventListener("click", () => openChat(c.id));
    list.append(button);
  }
  renderHeader();
}

function groupLabel(text) {
  const el = document.createElement("div");
  el.className = "group-label";
  el.textContent = text;
  return el;
}

/* ---------- safe mini-Markdown (builds DOM nodes, never innerHTML) ---------- */
function appendInline(parent, text) {
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parent.append(text.slice(last, match.index));
    const token = match[0];
    let el;
    if (token.startsWith("`")) {
      el = document.createElement("code");
      el.textContent = token.slice(1, -1);
    } else if (token.startsWith("**") || token.startsWith("__")) {
      el = document.createElement("strong");
      el.textContent = token.slice(2, -2);
    } else {
      el = document.createElement("em");
      el.textContent = token.slice(1, -1);
    }
    parent.append(el);
    last = match.index + token.length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

function appendTextBlock(parent, text) {
  const lines = text.split("\n");
  let list = null;
  let paragraph = null;
  const flush = () => {
    list = null;
    paragraph = null;
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flush();
      continue;
    }
    if (heading) {
      flush();
      const h = document.createElement("p");
      h.className = `md-heading md-h${heading[1].length}`;
      appendInline(h, heading[2]);
      parent.append(h);
    } else if (bullet || numbered) {
      const kind = bullet ? "UL" : "OL";
      if (!list || list.tagName !== kind) {
        paragraph = null;
        list = document.createElement(kind.toLowerCase());
        if (numbered && Number(numbered[1]) !== 1) list.start = Number(numbered[1]);
        parent.append(list);
      }
      const li = document.createElement("li");
      appendInline(li, bullet ? bullet[1] : numbered[2]);
      list.append(li);
    } else {
      list = null;
      if (!paragraph) {
        paragraph = document.createElement("p");
        parent.append(paragraph);
      } else {
        paragraph.append(document.createElement("br"));
      }
      appendInline(paragraph, line);
    }
  }
}

function codeBlock(code, language) {
  const wrap = document.createElement("div");
  wrap.className = "code-block";
  const bar = document.createElement("div");
  bar.className = "code-bar";
  const lang = document.createElement("span");
  lang.textContent = language || "code";
  const { button, labelEl } = createAstryxButton({ label: "Copy", icon: "copy", className: "code-copy" });
  button.addEventListener("click", async () => {
    try {
      await copyText(code);
      labelEl.textContent = "Copied";
      setTimeout(() => (labelEl.textContent = "Copy"), 1500);
    } catch {
      notice("Copy is unavailable. Select the code instead.");
    }
  });
  bar.append(lang, button);
  const pre = document.createElement("pre");
  const codeEl = document.createElement("code");
  codeEl.textContent = code;
  pre.append(codeEl);
  wrap.append(bar, pre);
  return wrap;
}

function renderRichText(container, text) {
  container.replaceChildren();
  const fence = /```([\w+.-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g;
  let last = 0;
  for (const match of text.matchAll(fence)) {
    if (match.index > last) appendTextBlock(container, text.slice(last, match.index));
    container.append(codeBlock(match[2].replace(/\n$/, ""), match[1]));
    last = match.index + match[0].length;
  }
  if (last < text.length) appendTextBlock(container, text.slice(last));
}

/* ---------- speech ---------- */
function readAloud(text, language) {
  if (!("speechSynthesis" in window)) {
    notice("Speech output is not available in this browser.");
    return;
  }
  speechSynthesis.cancel();
  // Do not read code blocks and Markdown symbols aloud.
  const spoken = text.replace(/```[\s\S]*?(```|$)/g, " (code block) ").replace(/[*_`#]/g, "");
  const utterance = new SpeechSynthesisUtterance(spoken);
  utterance.lang = locales[language] || "en-US";
  const voices = speechSynthesis.getVoices();
  const selected = voices.find((v) => v.voiceURI === prefs.voice && v.lang.split("-")[0] === language);
  const matching = voices.filter((v) => v.lang.split("-")[0] === language);
  utterance.voice = selected || matching.find((v) => /samantha|zira|jenny|female|woman|heera|swara|denise|helena/i.test(v.name)) || matching[0] || null;
  utterance.onerror = (event) => {
    if (!["interrupted", "canceled"].includes(event.error)) notice("This voice could not speak. Choose another installed voice in Preferences.");
  };
  speechSynthesis.speak(utterance);
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    await navigator.clipboard.writeText(text);
    return;
  }
  const helper = document.createElement("textarea");
  helper.value = text;
  helper.setAttribute("readonly", "");
  helper.style.position = "fixed";
  helper.style.opacity = "0";
  document.body.append(helper);
  helper.select();
  const ok = document.execCommand && document.execCommand("copy");
  helper.remove();
  if (!ok) throw new Error("Copy unavailable");
}

/* ---------- messages ---------- */
function isNearBottom() {
  const c = $("conversation");
  return c.scrollHeight - c.scrollTop - c.clientHeight < 120;
}
function scrollToBottom() {
  $("conversation").scrollTop = $("conversation").scrollHeight;
}

function messageRow(m, index) {
  const row = document.createElement("article");
  row.className = `message ${m.role}`;
  if (m.streaming) row.classList.add("streaming");
  const avatar = document.createElement("div");
  avatar.className = "message-avatar";
  avatar.textContent = m.role === "user" ? "Y" : "R";
  avatar.setAttribute("aria-hidden", "true");
  const body = document.createElement("div");
  body.className = "message-body";
  const heading = document.createElement("div");
  heading.className = "message-heading";
  heading.textContent = m.role === "user" ? "You" : "Riley";
  const time = document.createElement("small");
  const date = new Date(m.created_at);
  time.textContent = Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  heading.append(time);
  const content = document.createElement("div");
  content.className = "message-text";
  if (m.role === "assistant") renderRichText(content, m.content);
  else content.textContent = m.content;
  body.append(heading, content);

  if (!m.streaming) {
    const actions = document.createElement("div");
    actions.className = "message-actions";
    const { button: copy, labelEl: copyLabel } = createAstryxButton({ label: "Copy", icon: "copy", className: "message-action" });
    let resetTimer = null;
    copy.addEventListener("click", async () => {
      try {
        await copyText(m.content);
        copyLabel.textContent = "Copied";
        const slot = copy.querySelector(".astryx-button-icon");
        if (slot) slot.replaceChildren(createSvgIcon("check"));
        clearTimeout(resetTimer);
        resetTimer = setTimeout(() => {
          copyLabel.textContent = "Copy";
          if (slot) slot.replaceChildren(createSvgIcon("copy"));
        }, 1800);
      } catch {
        notice("Copy is unavailable. You can select the message text instead.");
      }
    });
    actions.append(copy);
    const isLast = index === messages.length - 1;
    const isLastUser = m.role === "user" && (index === messages.length - 1 || index === messages.length - 2);
    if (m.role === "assistant") {
      const { button: speak } = createAstryxButton({ label: "Read aloud", icon: "volume", className: "message-action" });
      speak.addEventListener("click", () => readAloud(m.content, m.language));
      actions.append(speak);
      if (isLast) {
        const { button: again } = createAstryxButton({ label: "Regenerate", icon: "refresh", className: "message-action", title: "Ask Riley to answer again" });
        again.disabled = busy;
        again.addEventListener("click", () => regenerate());
        actions.append(again);
      }
    }
    if (isLastUser) {
      const { button: edit } = createAstryxButton({ label: "Edit", icon: "edit", className: "message-action", title: "Edit and resend your last message" });
      edit.disabled = busy;
      edit.addEventListener("click", () => startEdit(m.content));
      actions.append(edit);
    }
    body.append(actions);
  }
  row.append(avatar, body);
  return { row, content };
}

function renderMessages() {
  $("welcome").hidden = messages.length > 0;
  $("messages").hidden = !messages.length;
  $("messages").replaceChildren();
  messages.forEach((m, i) => {
    const { row, content } = messageRow(m, i);
    if (m.streaming) m.node = content;
    $("messages").append(row);
  });
  scrollToBottom();
  renderHeader();
}

/* While streaming, only the growing reply is re-rendered, at most once per frame. */
let pendingFrame = 0;
const nextFrame = window.requestAnimationFrame ? (f) => window.requestAnimationFrame(f) : (f) => setTimeout(f, 16);
function updateStreamingNode(m) {
  if (pendingFrame) return;
  pendingFrame = nextFrame(() => {
    pendingFrame = 0;
    if (!m.node) return;
    const stick = isNearBottom();
    renderRichText(m.node, m.content);
    if (stick) scrollToBottom();
  });
}

/* ---------- busy state ---------- */
function setBusy(value) {
  busy = value;
  $("busy").hidden = !value;
  $("send").setAttribute("aria-busy", String(value));
  $("stop").hidden = !streaming;
  $("send").hidden = Boolean(streaming);
  for (const id of ["send", "new-chat", "language", "settings-open", "mobile-settings", "setup-open", "mic", "chat-search"]) {
    const el = $(id);
    if (el) el.disabled = value || (id === "mic" && !SpeechRecognition);
  }
  for (const b of document.querySelectorAll("[data-prompt]")) b.disabled = value;
  renderChats();
  for (const b of document.querySelectorAll(".message-actions button")) {
    if (/Regenerate|Edit/.test(b.textContent)) b.disabled = value;
  }
}

/* ---------- chats ---------- */
async function openChat(id) {
  if (busy) return;
  cancelEdit();
  setBusy(true);
  notice();
  try {
    const data = await api(`/api/chats/${encodeURIComponent(id)}`);
    active = id;
    messages = Array.isArray(data.messages) ? data.messages : [];
    renderMessages();
  } catch (error) {
    notice(error.message);
  } finally {
    setBusy(false);
  }
}

async function newChat() {
  if (busy) return;
  cancelEdit();
  setBusy(true);
  notice();
  try {
    const chat = await api("/api/chats", {});
    chats.unshift(chat);
    clearSearch();
    active = chat.id;
    messages = [];
    renderMessages();
    $("prompt").value = "";
    resizePrompt();
  } catch (error) {
    notice(error.message);
  } finally {
    setBusy(false);
    $("prompt").focus();
  }
}

/* ---------- sending & streaming ---------- */
async function runTurn({ prompt, replaceLast }) {
  if (busy) return;
  if (recognition) recognition.stop();
  notice();
  const backup = messages.slice();
  const controller = new AbortController();
  streaming = { controller };
  setBusy(true);
  $("busy-text").textContent = "Riley is thinking…";
  try {
    if (!active) {
      const chat = await api("/api/chats", {});
      chats.unshift(chat);
      active = chat.id;
    }
    if (replaceLast) {
      if (messages.length && messages[messages.length - 1].role === "assistant") messages.pop();
      if (messages.length && messages[messages.length - 1].role === "user") {
        const previous = messages.pop();
        if (prompt === undefined) prompt = previous.content;
      }
    }
    const language = $("language").value;
    const userMsg = { role: "user", content: prompt, language, created_at: new Date().toISOString() };
    const reply = { role: "assistant", content: "", language, created_at: new Date().toISOString(), streaming: true };
    messages.push(userMsg, reply);
    renderMessages();

    let finished = false;
    await streamApi(
      "/api/chat/stream",
      {
        chat_id: active,
        prompt,
        replace_last: Boolean(replaceLast),
        language,
        backend: prefs.backend || "local",
        model: prefs.model || "llama3.2",
        instructions: (prefs.instructions || "").slice(0, 2000),
      },
      (event) => {
        if (event.type === "start") {
          Object.assign(userMsg, event.user);
          $("busy-text").textContent = "Riley is replying…";
        } else if (event.type === "delta") {
          reply.content += event.text;
          updateStreamingNode(reply);
        } else if (event.type === "done") {
          finished = true;
          Object.assign(reply, event.reply, { streaming: false });
          if (Array.isArray(event.chats)) chats = event.chats;
          if (event.error) notice(`The reply was cut short: ${event.error}`);
        } else if (event.type === "error") {
          throw new Error(event.error);
        }
      },
      controller.signal,
    );
    if (!finished) throw new Error("The reply ended unexpectedly. Please try again.");
    delete reply.node;
    reply.streaming = false;
    $("prompt").value = "";
    resizePrompt();
    renderMessages();
    if (voiceOn) readAloud(reply.content, language);
  } catch (error) {
    if (error.name === "AbortError") {
      // Stopped by the user. The server keeps whatever was already written; reload to match it.
      streaming = null;
      setBusy(false);
      notice("Stopped.", { timeout: 2500 });
      await syncChat();
      return;
    }
    messages = backup;
    renderMessages();
    notice(error.message);
  } finally {
    streaming = null;
    setBusy(false);
    $("prompt").focus();
  }
}

async function syncChat() {
  if (!active) return;
  try {
    await new Promise((r) => setTimeout(r, 400));
    const [chatData, state] = await Promise.all([api(`/api/chats/${encodeURIComponent(active)}`), api("/api/state")]);
    messages = Array.isArray(chatData.messages) ? chatData.messages : [];
    chats = Array.isArray(state.chats) ? state.chats : chats;
    renderMessages();
    renderChats();
  } catch {
    /* Keep what is on screen. */
  }
}

function send(event) {
  event.preventDefault();
  const prompt = $("prompt").value.trim();
  if (!prompt || busy) return;
  const replaceLast = editing;
  cancelEdit({ keepText: true });
  runTurn({ prompt, replaceLast });
}

function regenerate() {
  if (busy || !messages.length) return;
  runTurn({ prompt: undefined, replaceLast: true });
}

function stopReply() {
  if (streaming) streaming.controller.abort();
}

function startEdit(text) {
  if (busy) return;
  editing = true;
  $("prompt").value = text;
  resizePrompt();
  $("composer").classList.add("editing");
  notice("Editing your last message. Send to replace it and get a new reply, or press Esc to cancel.");
  $("prompt").focus();
}

function cancelEdit({ keepText = false } = {}) {
  if (!editing) return;
  editing = false;
  $("composer").classList.remove("editing");
  if (!keepText) {
    $("prompt").value = "";
    resizePrompt();
    notice();
  }
}

/* ---------- search ---------- */
function clearSearch() {
  searchQuery = "";
  searchResults = [];
  $("chat-search").value = "";
}

$("chat-search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  const q = $("chat-search").value.trim();
  searchTimer = setTimeout(async () => {
    searchQuery = q;
    if (!q) {
      searchResults = [];
      renderChats();
      return;
    }
    try {
      const data = await api(`/api/search?q=${encodeURIComponent(q)}`);
      if (searchQuery !== q) return;
      searchResults = Array.isArray(data.results) ? data.results : [];
    } catch (error) {
      notice(error.message);
    }
    renderChats();
  }, 200);
});
$("chat-search").addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    clearSearch();
    renderChats();
    $("prompt").focus();
  }
});

/* ---------- composer ---------- */
function resizePrompt() {
  const p = $("prompt");
  p.style.height = "auto";
  p.style.height = Math.min(p.scrollHeight, 220) + "px";
  const n = p.value.length;
  $("char-count").textContent = n > 10000 ? `${n.toLocaleString()} / 12,000` : "";
}

$("composer").addEventListener("submit", send);
$("prompt").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $("composer").requestSubmit();
  }
});
$("prompt").addEventListener("input", resizePrompt);
$("stop").addEventListener("click", stopReply);
$("new-chat").addEventListener("click", newChat);

document.addEventListener("keydown", (event) => {
  const el = document.activeElement;
  const tag = el ? el.tagName : "";
  const typing = (el && el.isContentEditable) || ["INPUT", "TEXTAREA", "SELECT"].includes(tag);
  const dialogOpen = Boolean(document.querySelector("dialog[open]"));
  if (event.key === "Escape" && !dialogOpen) {
    if (streaming) {
      event.preventDefault();
      stopReply();
    } else if (editing) {
      event.preventDefault();
      cancelEdit();
    }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !dialogOpen) {
    event.preventDefault();
    $("chat-search").focus();
    $("chat-search").select();
    return;
  }
  if (event.key.toLowerCase() === "n" && !event.ctrlKey && !event.metaKey && !event.altKey && !typing && tag !== "BUTTON" && !dialogOpen) {
    event.preventDefault();
    newChat();
  }
});

for (const button of document.querySelectorAll("[data-prompt]")) {
  button.addEventListener("click", () => {
    $("prompt").value = button.dataset.prompt;
    $("composer").requestSubmit();
  });
}

$("language").addEventListener("change", () => {
  prefs.language = $("language").value;
  savePrefs();
  if ("speechSynthesis" in window) speechSynthesis.cancel();
});

$("theme").addEventListener("click", () => {
  prefs.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  savePrefs();
  applyAppearance();
});
$("mobile-settings").addEventListener("click", () => $("settings-open").click());
$("mobile-theme").addEventListener("click", () => $("theme").click());

$("voice").addEventListener("click", () => {
  voiceOn = !voiceOn;
  $("voice").setAttribute("aria-pressed", String(voiceOn));
  $("voice").dataset.isPressed = String(voiceOn);
  setButtonLabel($("voice"), voiceOn ? "Voice on" : "Voice off");
  if (!voiceOn && "speechSynthesis" in window) speechSynthesis.cancel();
});

/* ---------- pin / rename / export / delete ---------- */
$("pin").addEventListener("click", async () => {
  const chat = activeChat();
  if (!chat || busy) return;
  try {
    const data = await api("/api/pin", { chat_id: chat.id, pinned: !chat.pinned });
    chats = data.chats;
    renderChats();
    notice(chat.pinned ? "Unpinned." : "Pinned to the top.", { timeout: 2000 });
  } catch (error) {
    notice(error.message);
  }
});

$("rename").addEventListener("click", () => {
  const chat = activeChat();
  if (!chat || busy) return;
  $("rename-input").value = chat.title;
  $("rename-dialog").returnValue = "";
  $("rename-dialog").showModal();
  $("rename-input").select();
});
$("rename-dialog").addEventListener("close", async () => {
  const chat = activeChat();
  const title = $("rename-input").value.trim();
  if ($("rename-dialog").returnValue !== "save" || !chat || !title || title === chat.title) return;
  try {
    const data = await api("/api/rename", { chat_id: chat.id, title });
    chats = data.chats;
    renderChats();
  } catch (error) {
    notice(error.message);
  }
});

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function safeFileName(text) {
  return (text || "conversation").replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60).replace(/\s+/g, "-") || "conversation";
}

$("export").addEventListener("click", () => {
  if (!messages.length) return;
  const title = activeChat()?.title;
  download(`riley-${safeFileName(title)}.json`, JSON.stringify({ app: "RILEY by NovaForge", title, messages: messages.map(({ node, streaming: s, ...m }) => m) }, null, 2), "application/json");
});

$("export-md").addEventListener("click", () => {
  if (!messages.length) return;
  const title = activeChat()?.title || "Conversation";
  const lines = [`# ${title}`, "", `_Exported from Riley · NovaForge on ${new Date().toLocaleString()}_`, ""];
  for (const m of messages) {
    const when = new Date(m.created_at);
    lines.push(`### ${m.role === "user" ? "You" : "Riley"}${Number.isNaN(when.getTime()) ? "" : ` · ${when.toLocaleString()}`}`, "", m.content, "");
  }
  download(`riley-${safeFileName(title)}.md`, lines.join("\n"), "text/markdown");
});

$("delete").addEventListener("click", () => {
  if (active && !busy) {
    $("confirm-delete").returnValue = "";
    $("confirm-delete").showModal();
  }
});
$("confirm-delete").addEventListener("close", async () => {
  if ($("confirm-delete").returnValue !== "delete" || !active || busy) return;
  setBusy(true);
  try {
    await api("/api/delete", { chat_id: active });
    chats = chats.filter((c) => c.id !== active);
    searchResults = searchResults.filter((c) => c.id !== active);
    active = null;
    messages = [];
    renderMessages();
    notice("Conversation deleted.", { timeout: 2500 });
  } catch (error) {
    notice(error.message);
  } finally {
    setBusy(false);
  }
});

/* ---------- preferences ---------- */
function populateVoices() {
  if (!("speechSynthesis" in window)) return;
  const select = $("voice-select");
  select.replaceChildren(new Option("Automatic · default system voice", ""));
  for (const v of speechSynthesis.getVoices()) select.add(new Option(`${v.name} · ${v.lang}`, v.voiceURI));
  select.value = prefs.voice || "";
}
if ("speechSynthesis" in window) {
  speechSynthesis.addEventListener("voiceschanged", populateVoices);
  populateVoices();
}

for (const dialogId of ["settings", "confirm-delete", "setup", "rename-dialog"]) {
  const dialog = $(dialogId);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close("cancel");
  });
}

function fillModelList(models) {
  $("model-list").replaceChildren(...models.map((m) => new Option(m.name, m.name)));
}

$("settings-open").addEventListener("click", () => {
  $("backend").value = prefs.backend || "local";
  $("model").value = prefs.model || "llama3.2";
  $("instructions").value = prefs.instructions || "";
  $("instructions-count").textContent = String($("instructions").value.length);
  $("reply-font").value = document.documentElement.dataset.replyFont;
  $("text-size").value = document.documentElement.dataset.textSize;
  populateVoices();
  $("settings").returnValue = "";
  $("settings").showModal();
  api("/api/ollama/status").then((s) => fillModelList(s.models || [])).catch(() => {});
});
$("instructions").addEventListener("input", () => ($("instructions-count").textContent = String($("instructions").value.length)));
// Preview font and size changes immediately.
$("reply-font").addEventListener("change", () => (document.documentElement.dataset.replyFont = $("reply-font").value));
$("text-size").addEventListener("change", () => (document.documentElement.dataset.textSize = $("text-size").value));

$("settings").addEventListener("close", () => {
  if ($("settings").returnValue === "save") {
    const model = $("model").value.trim() || "llama3.2";
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(model) || model.includes("..")) {
      notice("That model name is not valid. Use letters, numbers and . _ : / - only.");
      applyAppearance();
      return;
    }
    prefs.backend = $("backend").value;
    prefs.model = model;
    prefs.voice = $("voice-select").value;
    prefs.instructions = $("instructions").value.trim().slice(0, 2000);
    prefs.replyFont = $("reply-font").value;
    prefs.textSize = $("text-size").value;
    savePrefs();
    modeLabel();
    notice("Preferences saved. They apply to your next message.", { timeout: 3000 });
  }
  applyAppearance();
});

/* ---------- local AI setup wizard ---------- */
function formatBytes(bytes) {
  if (!bytes) return "";
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

async function checkOllama() {
  $("setup-badge").textContent = "Checking…";
  $("setup-badge").dataset.state = "checking";
  let status = { running: false, models: [] };
  try {
    status = await api("/api/ollama/status");
  } catch (error) {
    $("setup-status").textContent = error.message;
  }
  const running = Boolean(status.running);
  $("setup-badge").textContent = running ? "Ready" : "Not found";
  $("setup-badge").dataset.state = running ? "ok" : "missing";
  $("setup-status").textContent = running
    ? `Ollama ${status.version || ""} is running. Great, this step is done.`
    : "Ollama isn't running. Download and install it, open the Ollama app, then click Check again.";
  $("step-install").dataset.done = String(running);
  $("setup-pull").disabled = !running;
  renderInstalledModels(status.models || [], running);
  fillModelList(status.models || []);
  return status;
}

function renderInstalledModels(models, running) {
  const box = $("setup-models");
  box.replaceChildren();
  if (!models.length) {
    const p = document.createElement("p");
    p.className = "field-help";
    p.textContent = running ? "No models yet. Download one in step 2." : "Finish step 1 first.";
    box.append(p);
    return;
  }
  for (const m of models) {
    const row = document.createElement("div");
    row.className = "model-row";
    const name = document.createElement("span");
    name.className = "model-name";
    name.textContent = m.name;
    const size = document.createElement("small");
    size.textContent = formatBytes(m.size);
    const inUse = prefs.backend === "ollama" && prefs.model === m.name;
    const { button } = createAstryxButton({ label: inUse ? "In use" : "Use this model", variant: inUse ? "secondary" : "primary", size: "sm", icon: inUse ? "check" : null });
    button.disabled = inUse;
    button.addEventListener("click", () => {
      prefs.backend = "ollama";
      prefs.model = m.name;
      savePrefs();
      modeLabel();
      renderInstalledModels(models, running);
      notice(`Riley will now use ${m.name}. The first reply can take a little longer while it loads.`, { timeout: 5000 });
    });
    row.append(name, size, button);
    box.append(row);
  }
}

$("setup-open").addEventListener("click", () => {
  $("setup").returnValue = "";
  $("setup").showModal();
  checkOllama();
});
$("setup-check").addEventListener("click", checkOllama);
$("setup-pull-model").addEventListener("change", () => {
  const custom = $("setup-pull-model").value === "custom";
  $("setup-custom-model").hidden = !custom;
  if (custom) $("setup-custom-model").focus();
});

let pulling = false;
$("setup-pull").addEventListener("click", async () => {
  if (pulling) return;
  const choice = $("setup-pull-model").value;
  const model = choice === "custom" ? $("setup-custom-model").value.trim() : choice;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(model) || model.includes("..")) {
    $("setup-pull-status").textContent = "Enter a valid model name, for example llama3.2";
    return;
  }
  pulling = true;
  $("setup-pull").disabled = true;
  $("setup-progress").hidden = false;
  $("setup-progress").removeAttribute("value");
  $("setup-pull-status").textContent = `Starting download of ${model}…`;
  try {
    let ok = false;
    await streamApi("/api/ollama/pull", { model }, (event) => {
      if (event.type === "progress") {
        if (event.total && event.completed != null) {
          const pct = Math.min(100, Math.round((event.completed / event.total) * 100));
          $("setup-progress").value = pct;
          $("setup-pull-status").textContent = `${event.status || "Downloading"} · ${pct}% of ${formatBytes(event.total)}`;
        } else {
          $("setup-pull-status").textContent = event.status || "Working…";
        }
      } else if (event.type === "done") {
        ok = true;
      } else if (event.type === "error") {
        throw new Error(event.error);
      }
    });
    if (!ok) throw new Error("The download ended early. Please try again.");
    $("setup-progress").value = 100;
    $("setup-pull-status").textContent = `${model} is ready. Choose it in step 3.`;
    await checkOllama();
  } catch (error) {
    $("setup-progress").hidden = true;
    $("setup-pull-status").textContent = error.message;
  } finally {
    pulling = false;
    $("setup-pull").disabled = false;
  }
});

/* ---------- dictation ---------- */
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!SpeechRecognition) {
  $("mic").disabled = true;
  $("mic").title = "Dictation needs a browser with speech recognition, such as Microsoft Edge or Chrome.";
}

function resetMic() {
  recognition = null;
  $("mic").setAttribute("aria-pressed", "false");
  $("mic").dataset.isPressed = "false";
  setButtonLabel($("mic"), "Voice input");
}

$("mic").addEventListener("click", () => {
  if (!SpeechRecognition) return;
  if (recognition) {
    recognition.stop();
    return;
  }
  if (!prefs.dictationOk) {
    if (!window.confirm("Start browser dictation? Your browser will request microphone access and may send audio to its speech recognition service.")) return;
    prefs.dictationOk = true;
    savePrefs();
  }
  const session = new SpeechRecognition();
  recognition = session;
  session.lang = locales[$("language").value];
  session.interimResults = false;
  session.maxAlternatives = 1;
  session.onstart = () => {
    $("mic").setAttribute("aria-pressed", "true");
    $("mic").dataset.isPressed = "true";
    setButtonLabel($("mic"), "Listening…");
    notice("Listening. Speak your message; you can review it before sending.");
  };
  session.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript || "";
    $("prompt").value = ($("prompt").value + " " + transcript).trim();
    resizePrompt();
    notice("Dictation added. Review your message, then send.", { timeout: 4000 });
  };
  session.onerror = (event) => notice(`Dictation could not finish (${event.error}). Check microphone permissions or type your message.`);
  session.onend = resetMic;
  try {
    session.start();
  } catch {
    resetMic();
    notice("Could not start the microphone. Try again or type a message.");
  }
});

/* ---------- start ---------- */
async function init() {
  setBusy(true);
  try {
    const state = await api("/api/state");
    token = state.token;
    chats = Array.isArray(state.chats) ? state.chats : [];
    prefs.backend = prefs.backend || state.backend;
    prefs.model = prefs.model || state.model;
    $("language").value = locales[prefs.language] ? prefs.language : state.language;
    modeLabel();
    if (chats.length) {
      active = chats[0].id;
      const chatData = await api(`/api/chats/${encodeURIComponent(active)}`);
      messages = Array.isArray(chatData.messages) ? chatData.messages : [];
    }
    renderMessages();
    if (prefs.backend !== "ollama" && !prefs.seenSetupHint) {
      notice("Tip: click “Set up local AI” in the sidebar for full AI conversations. It takes a few clicks.", { timeout: 9000 });
      prefs.seenSetupHint = true;
      savePrefs();
    }
  } catch (error) {
    notice(error.message);
  } finally {
    setBusy(false);
    if (!SpeechRecognition) $("mic").disabled = true;
    $("prompt").focus();
  }
}

init();
