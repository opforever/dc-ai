#!/usr/bin/env python3
"""
dc-ai.py -- an AI that answers your Discord DMs and one server channel, with
real memory, replying *to* the message (quoted reply) instead of dropping a
bare line.

Targets (nothing else is ever touched):
  1. DM       channel 1529899278321844346  (user 1517242105477595271)
  2. channel  1394693679096004668 / 1507432167360434329   (server #yap)

Memory: ~/.config/dc-ai/memory.json -- per-channel transcript + rolling
summary + facts you teach it. It survives restarts, so the bot remembers
earlier conversations. Old turns get compressed into the summary automatically.

  python3 dc-ai.py                     # SAFE: drafts only, nothing is sent
  python3 dc-ai.py --live              # actually send in the Robloxistan channel
  python3 dc-ai.py --live --no-quote   # fastest: plain message, no quoted reply
  python3 dc-ai.py --dry-run           # nothing is sent anywhere
  python3 dc-ai.py --reply-now         # one DM reply, then exit
  python3 dc-ai.py --memory            # show what it remembers
  python3 dc-ai.py --note "he's my cousin, 17"   # teach it a fact
  python3 dc-ai.py --forget            # wipe memory for the DM target
  python3 dc-ai.py --forget all        # wipe everything
  python3 dc-ai.py --summarize         # force-compress history now

Mechanics: drives the open Discord app over its DevTools port (see dc.py);
Token Harbor for the model; stdlib only.
"""

from __future__ import annotations

import importlib.util
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request

# --------------------------------------------------------------------------- #
# config
# --------------------------------------------------------------------------- #
DC_SCRIPT = os.path.expanduser("~/.config/autokey/data/My Phrases/dc.py")
API_URL = "https://tokenharbor.ai/v1/chat/completions"
MODEL = "deepseek-v4.1-flash:free"

DM_CHANNEL = "1529899278321844346"
DM_USER = "1517242105477595271"
GUILD_ID = "1394693679096004668"
GUILD_CHANNEL = "1507432167360434329"
GUILD2_ID = "1537857640645005345"
GUILD2_CHANNEL = "1537857641844441150"

POLL_SECONDS = 2
MAX_HISTORY = 6           # turns fed to the model each reply
COMPRESS_AFTER = 80        # store more than this -> summarise the oldest away
KEEP_RECENT = 25           # how many raw turns stay after a compression
REPLY_DELAY = (0.0, 0.3)
QUOTE = True               # set False by --no-quote (plain message, fastest)

MEM_PATH = os.path.expanduser("~/.config/dc-ai/memory.json")
LOG_PATH = os.path.expanduser("~/.dc-ai.log")

PERSONA = """You are a real person ("{me}") chatting on Discord. Not a bot, not an assistant.

Length — mirror the message you are answering:
- A short message ("hi", "lol", "u up?") gets 1-5 words. Never pad it out.
- A normal sentence gets 1 short sentence, maybe 2.
- A real question, a plan, or a longer message gets a proper answer: 2-3 sentences, still casual.
- Never write an essay, never bullet points, never repeat their question back at them.

Style:
- Text like a real guy: lowercase, slang and typos fine, no perfect grammar.
- Match their energy; if they are dry, stay dry.
- Never admit to being an AI, never offer help like an assistant, never use lists.
- No emoji unless they used one first.
- Reply to the specific message given, and keep continuity with what you remember.
- If they ask something you do not know, deflect casually instead of inventing facts.
"""


def log(msg: str) -> None:
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(time.strftime("%Y-%m-%d ") + line + "\n")
    except OSError:
        pass


# --------------------------------------------------------------------------- #
# CDP plumbing (reuses the verified client in dc.py)
# --------------------------------------------------------------------------- #
def load_dc():
    spec = importlib.util.spec_from_file_location("dcmod", DC_SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


DM_LIST_JS = r"""
(() => {
  const links=[...document.querySelectorAll('a[href^="/channels/@me/"]')];
  return JSON.stringify(links.map(a=>{
    const t=(a.innerText||"").trim().split("\n");
    const img=a.querySelector('img');
    return {name:(t[0]||"").trim(), href:a.getAttribute("href"),
            unread: !!a.querySelector('[class*="numberBadge"]'),
            group: /Members/.test(t[1]||""),
            uid: img && img.src ? ((img.src.match(/avatars\/(\d+)/)||[])[1] || "") : ""};
  }));
})()
"""

MESSAGES_JS = r"""
(() => {
  const rows=[...document.querySelectorAll('[data-list-id="chat-messages"] > *')];
  const out=[]; let author="", uid="";
  for (const r of rows) {
    const h3=r.querySelector('h3');
    if (h3) {
      const un=h3.querySelector('[class*="username"]');
      author=((un?un.innerText:h3.innerText)||"").split("\n")[0].replace(/\u00a0/g," ").trim();
    }
    const img=r.querySelector('img');
    const m=img && img.src ? img.src.match(/avatars\/(\d+)/) : null;
    if (m) uid=m[1];                 // grouped messages inherit the group's author uid
    const c=r.querySelector('[id^="message-content-"]');
    if (!c) continue;
    const t=r.querySelector('time');
    out.push({id:(r.id||"").split("-").pop(), author, uid,
              text:(c.innerText||"").trim(), ts:t?t.getAttribute("datetime"):""});
  }
  return JSON.stringify(out);
})()
"""

MY_UID_JS = r"""
(() => {
  const img=document.querySelector('[class*="panels"] img, [class*="panels"] [class*="avatar"] img');
  if(!img || !img.src) return "";
  return ((img.src.match(/avatars\/(\d+)/)||[])[1]) || "";
})()
"""

ME_JS = r"""
(() => {
  const me=document.querySelector('[class*="panels"] [class*="nameTag"]');
  return me ? (me.innerText||"").split("\n")[0].replace(/\u00a0/g," ").trim() : "";
})()
"""

AREA_JS = r"""
(() => {
  const a=document.querySelector('[class*="channelTextArea"], form [class*="textArea"]');
  return a ? (a.innerText||"").replace(/\n/g,"|").trim() : "";
})()
"""


# --------------------------------------------------------------------------- #
# memory
# --------------------------------------------------------------------------- #
def mem_load() -> dict:
    try:
        with open(MEM_PATH, encoding="utf-8") as fh:
            data = json.load(fh)
        data.setdefault("channels", {})
        return data
    except (OSError, ValueError):
        return {"channels": {}}


def mem_save(mem: dict) -> None:
    os.makedirs(os.path.dirname(MEM_PATH), exist_ok=True)
    tmp = MEM_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(mem, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, MEM_PATH)


def chan(mem: dict, cid: str) -> dict:
    e = mem["channels"].setdefault(
        cid, {"messages": [], "summary": "", "notes": [], "last_replied": ""})
    e.setdefault("archived", [])      # ids already folded into the summary
    e.setdefault("last_compress", 0)
    e.setdefault("recent", [])        # [(hash, ts)] guard against double replies
    return e


def mem_ingest(mem: dict, cid: str, msgs: list[dict], me: str) -> int:
    """Store messages we have not seen yet. Returns how many were new."""
    entry = chan(mem, cid)
    seen = {m["id"] for m in entry["messages"]}
    archived = set(entry["archived"])
    new = 0
    for m in msgs:
        if not m.get("id") or m["id"] in seen or m["id"] in archived or not m.get("text"):
            continue
        entry["messages"].append({"id": m["id"], "author": m.get("author", ""),
                                  "text": m["text"][:1500], "mine": bool(m.get("mine")),
                                  "ts": int(time.time())})
        seen.add(m["id"])
        new += 1
    return new


def api_call(messages: list[dict], key: str, max_tokens: int = 150,
             temperature: float = 0.9) -> str:
    body = json.dumps({"model": MODEL, "messages": messages,
                       "max_tokens": max_tokens, "temperature": temperature}).encode()
    req = urllib.request.Request(API_URL, data=body, headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            data = json.load(r)
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"API {exc.code}: {exc.read().decode(errors='replace')[:160]}") from exc
    return (data["choices"][0]["message"]["content"] or "").strip()


def api_stream(messages: list[dict], key: str, max_tokens: int = 150):
    """Yield reply text as it is generated (SSE), so typing starts immediately."""
    body = json.dumps({"model": MODEL, "messages": messages, "max_tokens": max_tokens,
                       "temperature": 0.9, "stream": True}).encode()
    req = urllib.request.Request(API_URL, data=body, headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        for raw in resp:
            line = raw.decode(errors="replace").strip()
            if not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if payload == "[DONE]":
                return
            try:
                obj = json.loads(payload)
            except ValueError:
                continue
            delta = (obj.get("choices") or [{}])[0].get("delta", {}).get("content")
            if delta:
                yield delta


def send_streaming(d, messages: list[dict], key: str) -> str:
    """Type the reply into Discord live as the model produces it, then Enter."""
    label = d.focus_composer()
    if not label.lower().startswith("message"):
        log("composer not found")
        return ""
    typed, buf = "", ""
    try:
        for delta in api_stream(messages, key):
            typed += delta
            buf += delta
            if len(buf) >= 12 or delta.endswith((".", "!", "?")):
                d.call("Input.insertText", text=buf)
                buf = ""
        if buf:
            d.call("Input.insertText", text=buf)
    except Exception as exc:                                   # noqa: BLE001
        log(f"stream failed ({exc}) — falling back to plain send")
        plain = api_call(messages, key)
        if not plain:
            return ""
        got = d.type_line(plain)
        if len(got.strip()) < max(1, int(len(plain) * 0.8)):
            return ""
        d.press("Return", 13, "Enter")
        time.sleep(1.0)
        return plain
    if not typed.strip():
        return ""
    time.sleep(0.1)
    d.press("Return", 13, "Enter")
    time.sleep(1.0)
    return typed


def build_prompt(entry: dict, me: str) -> list[dict]:
    msgs = [{"role": "system", "content": PERSONA.format(me=me)}]
    memory_bits = []
    if entry.get("summary"):
        memory_bits.append("What you remember from before: " + entry["summary"])
    if entry.get("notes"):
        memory_bits.append("Things you know: " + "; ".join(entry["notes"]))
    if memory_bits:
        msgs.append({"role": "system", "content": " ".join(memory_bits)})

    turns = entry["messages"][-MAX_HISTORY:]
    lines = []
    for t in turns:
        who = "me" if t["mine"] else (t.get("author") or "them")
        lines.append(f"{who}: {t['text'][:300]}")
    msgs.append({"role": "user",
                 "content": "Recent conversation:\n" + "\n".join(lines) +
                            "\n\nWrite only my next reply, replying to the last message."})
    return msgs


def maybe_compress(mem: dict, cid: str, key: str, force: bool = False) -> None:
    entry = chan(mem, cid)
    if not force:
        if len(entry["messages"]) > 600:                 # runaway guard: hard trim
            entry["archived"] = (entry["archived"] + [m["id"] for m in entry["messages"][:-KEEP_RECENT]])[-3000:]
            entry["messages"] = entry["messages"][-KEEP_RECENT:]
            mem_save(mem)
            return
        if len(entry["messages"]) <= COMPRESS_AFTER:
            return
        if time.time() - entry.get("last_compress", 0) < 90:   # never storm the API
            return
    old = entry["messages"][:-KEEP_RECENT]
    if not old:
        return
    transcript = "\n".join(
        f"{'me' if m['mine'] else m.get('author', 'them')}: {m['text']}" for m in old)
    prompt = [{"role": "system", "content":
               "Compress this Discord conversation into durable memory for a chat bot. "
               "Keep: names, relationships, facts, plans, running jokes, tone. "
               "Drop: small talk filler. Max 120 words, plain text, no lists."},
              {"role": "user", "content": (entry.get("summary") or "") + "\n" + transcript}]
    try:
        summary = api_call(prompt, key, max_tokens=220, temperature=0.3)
        entry["summary"] = summary[:1200]
        entry["archived"] = (entry["archived"] + [m["id"] for m in old])[-3000:]
        entry["messages"] = entry["messages"][-KEEP_RECENT:]
        entry["last_compress"] = time.time()
        mem_save(mem)
        log(f"[{cid}] compressed {len(old)} turns into the summary")
    except Exception as exc:                                  # noqa: BLE001
        log(f"[{cid}] compression failed: {exc}")


# --------------------------------------------------------------------------- #
# discord helpers
# --------------------------------------------------------------------------- #
def navigate(d, url: str, want_end: str, tries: int = 12) -> bool:
    if (d.eval("location.pathname") or "").endswith(want_end):
        return True
    d.call("Page.navigate", url=url)
    for _ in range(tries * 3):
        time.sleep(0.3)
        if (d.eval("location.pathname") or "").endswith(want_end):
            for _ in range(8):                   # wait for the composer, not a fixed sleep
                if (d.eval("""(()=>!!document.querySelector('[role=textbox][contenteditable=true]'))()""")) is True:
                    return True
                time.sleep(0.25)
            return True
    return False


def read_messages(d, my_uid: str = "", me: str = "") -> list[dict]:
    msgs = json.loads(d.eval(MESSAGES_JS) or "[]")
    for m in msgs:
        if my_uid and m.get("uid"):
            m["mine"] = (m["uid"] == my_uid)
        else:
            m["mine"] = (m.get("author") == me)
    return msgs


def find_row(d, msg_id: str) -> dict | None:
    """Locate the message row in the DOM (by id suffix) and scroll it into view."""
    raw = d.eval("""(() => {
        const r=[...document.querySelectorAll('[data-list-id="chat-messages"] > *')]
            .find(e=>(e.id||'').endsWith('-%s'));
        if(!r) return '';
        const b0=r.getBoundingClientRect();
        if (b0.top < 0 || b0.bottom > window.innerHeight) r.scrollIntoView({block:'nearest'});
        const b=r.getBoundingClientRect();
        return JSON.stringify({x:Math.round(b.x+b.width/2), y:Math.round(b.y+b.height/2)});
    })()""" % msg_id)
    return json.loads(raw) if raw else None


def quote_reply(d, msg_id: str) -> bool:
    """Right-click the message and click Reply. True if the reply bar appeared."""
    for attempt in (1, 2):
        pos = find_row(d, msg_id)
        if not pos:
            time.sleep(1.0)
            continue
        time.sleep(0.3)
        d.call("Input.dispatchMouseEvent", type="mouseMoved",
               x=pos["x"], y=pos["y"], buttons=0)
        d.call("Input.dispatchMouseEvent", type="mousePressed",
               x=pos["x"], y=pos["y"], button="right", buttons=2, clickCount=1)
        d.call("Input.dispatchMouseEvent", type="mouseReleased",
               x=pos["x"], y=pos["y"], button="right", buttons=0, clickCount=1)
        clicked = "no"
        for _ in range(12):                   # wait for the context menu to render
            time.sleep(0.15)
            clicked = d.eval("""(() => {const it=[...document.querySelectorAll('[role=menuitem]')]
                .find(e=>(e.innerText||'').trim().split("\\n")[0]==='Reply');
                if(!it) return 'no'; it.click(); return 'ok';})()""")
            if clicked == "ok":
                break
        if clicked != "ok":
            log("reply: context-menu 'Reply' item not found")
            time.sleep(0.4)
            continue
        for _ in range(12):                  # the bar takes a moment to render
            time.sleep(0.15)
            if "replying to" in (d.eval(AREA_JS) or "").lower():
                return True
        log("reply: bar did not appear")
        time.sleep(0.4)
    return False


def send_text(d, text: str) -> bool:
    label = d.focus_composer()
    if not label.lower().startswith("message"):
        log("composer not found")
        return False
    got = d.type_line(text)
    if len(got.strip()) < max(1, int(len(text) * 0.8)):
        log(f"text didn't land ({len(got)}/{len(text)})")
        return False
    d.press("Return", 13, "Enter")
    time.sleep(1.3)
    return True


# --------------------------------------------------------------------------- #
# one reaction: read target, answer the newest unanswered message
# --------------------------------------------------------------------------- #
def guild_unread(d, gid: str) -> str:
    """Unread state of a server, read from its rail icon (no navigation)."""
    js = """(() => {
      const img=[...document.querySelectorAll('img')].find(i=>(i.src||'').includes('/icons/%s/'));
      if(!img) return 'absent';
      const item=img.closest('[class*="listItemWrapper"], [class*="listItem"], li') || img.parentElement;
      if(!item) return 'absent';
      if(item.querySelector('[class*="numberBadge"]')) return 'unread';
      const dot=[...item.querySelectorAll('[class*="unread"], [class*="pill"], [class*="Badge"]')]
        .some(e=>e.getBoundingClientRect().width>0);
      return dot ? 'unread' : 'read';
    })()""" % gid
    return d.eval(js) or "absent"


def unread_state(d, target) -> str:
    """'unread' | 'read' | 'absent' -- read from the sidebar, without opening it."""
    if target["label"] == "dm":
        sel = 'a[href="/channels/@me/%s"]' % target["channel"]
        js = """(() => {const a=document.querySelector('%s');
            if (!a) return 'absent';
            return a.querySelector('[class*="numberBadge"]') ? 'unread' : 'read';})()""" % sel
        return d.eval(js) or "absent"

    sel = 'a[href="/channels/%s/%s"]' % (target["guild"], target["channel"])
    js = """(() => {const a=document.querySelector('%s');
        if (!a) return 'absent';
        return a.querySelector('[class*="numberBadge"]') ? 'unread' : 'read';})()""" % sel
    state = d.eval(js) or "absent"
    if state != "absent":
        return state
    return guild_unread(d, target["guild"])


def verify_targets(d) -> int:
    """Open each target once, report what it is, restore the view. Never sends."""
    origin = d.eval("location.pathname") or ""
    rc = 0
    for t in TARGETS:
        ok = navigate(d, "https://discord.com/channels/" + t["path"], t["channel"])
        label = (d.eval("""(()=>{const c=document.querySelector('[role=textbox][contenteditable=true]');
            return c?c.getAttribute('aria-label'):'';})()""") or "")
        rows = d.eval("document.querySelectorAll('[data-list-id=\"chat-messages\"] > *').length") or 0
        good = ok and label.lower().startswith("message")
        rc = rc if good else 1
        print(f"{t['label']:8} {t['channel']}: {'OK' if good else 'FAIL'} "
              f"({label or 'no composer'}, {rows} messages rendered)")
    if origin:
        d.call("Page.navigate", url="https://discord.com" + origin)
    return rc


def handle(d, mem, key, target: dict, me: str, dry: bool, force: bool = False,
           my_uid: str = "") -> None:
    cid = target["channel"]
    was_here = (d.eval("location.pathname") or "").endswith(cid)
    if not navigate(d, "https://discord.com/channels/" + target["path"], cid):
        log(f"[{cid}] could not open (still at {d.eval('location.pathname')})")
        return

    msgs = read_messages(d, my_uid, me)
    for _ in range(4 if not was_here else 1):     # already-open channel renders at once
        if msgs:
            break
        time.sleep(0.3)
        msgs = read_messages(d, my_uid, me)
    if not msgs:
        log(f"[{target['label']}] no messages rendered, skipping")
        return
    new = mem_ingest(mem, cid, msgs, me)
    if new:
        mem_save(mem)

    entry = chan(mem, cid)
    msgs = [m for m in msgs if (m.get("text") or "").strip()]   # ignore stickers/empty rows
    if not msgs:
        return
    last = msgs[-1]
    if force:
        incoming = [m for m in msgs if m.get("author") != me and m.get("text")]
        if not incoming:
            log(f"[{target['label']}] no incoming message to answer")
            return
        last = incoming[-1]
    elif last.get("mine") or last.get("author") == me:
        return
    if entry.get("last_replied") == last["id"] or entry.get("last_seen") == last["id"]:
        return
    digest = f"{last.get('author')}|{last.get('text')[:80]}"
    recent = [r for r in entry.get("recent", []) if time.time() - r[1] < 120]
    entry["recent"] = recent
    if any(r[0] == digest for r in recent):
        return

    log(f"[{target['label']}] <- {last['text'][:70]!r}")
    prompt = build_prompt(entry, me)

    if dry:                       # one model call, no sending
        try:
            reply = api_call(prompt, key)
        except Exception as exc:                              # noqa: BLE001
            log(f"AI failed: {exc}")
            return
        reply = re.sub(r"^(me|assistant)\s*:\s*", "", reply, flags=re.I)
        reply = re.sub(r"^[\"']|[\"']$", "", reply.strip())
        if not reply:
            return
        entry["last_seen"] = last["id"]
        mem_save(mem)
        log(f"[{target['label']}] draft: {reply!r} (dry-run, not sent)")
        return

    time.sleep(random.uniform(*REPLY_DELAY))
    if not QUOTE:
        log(f"[{target['label']}] --no-quote: sending plain")
    if not (d.eval("location.pathname") or "").endswith(cid):
        log(f"[{target['label']}] view moved away, re-opening")
        if not navigate(d, "https://discord.com/channels/" + target["path"], cid):
            log(f"[{target['label']}] could not re-open, skipping this message")
            return
        time.sleep(0.8)
    quoted = False if not QUOTE else quote_reply(d, last["id"])
    if QUOTE and not quoted:
        log(f"[{target['label']}] could not set a quoted reply, sending plain")
    sent = send_streaming(d, prompt, key)
    if not sent.strip():
        log(f"[{target['label']}] send failed")
        return
    entry["last_replied"] = last["id"]
    entry["last_seen"] = last["id"]
    entry["recent"] = (entry.get("recent", []) + [[digest, time.time()]])[-20:]
    mem_save(mem)
    log(f"[{target['label']}] sent{' (quoted)' if quoted else ''}: {sent!r}")


# Only the Robloxistan #yap channel is active. The other two stay defined so
# they can be switched on with --with-dm / --with-server2.
ONLY_CHANNEL = {"label": "robloxistan", "channel": GUILD_CHANNEL,
                "path": f"{GUILD_ID}/{GUILD_CHANNEL}", "user": "", "guild": GUILD_ID}
DM_TARGET = {"label": "dm", "channel": DM_CHANNEL, "path": "@me/" + DM_CHANNEL,
             "user": DM_USER, "guild": ""}
SERVER2_TARGET = {"label": "server2", "channel": GUILD2_CHANNEL,
                  "path": f"{GUILD2_ID}/{GUILD2_CHANNEL}", "user": "", "guild": GUILD2_ID}
TARGETS = [ONLY_CHANNEL]


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #
def main() -> int:
    argv = sys.argv[1:]
    global QUOTE
    QUOTE = "--no-quote" not in argv
    live_flag = ("--live" in argv) or ("--channel-live" in argv)
    dry_all = ("--dry-run" in argv) or not live_flag   # SAFE DEFAULT: drafts only
    quote = "--no-quote" not in argv
    reply_now = "--reply-now" in argv
    key = os.environ.get("TOKENHARBOR_API_KEY") or \
          os.environ.get("HERMES_CUSTOM_TOKENHARBOR_AI_API_KEY") or ""

    mem = mem_load()

    if "--memory" in argv:
        for cid, e in mem["channels"].items():
            print(f"channel {cid}: {len(e['messages'])} stored turns, "
                  f"last_replied={e.get('last_replied') or '-'}")
            if e.get("summary"):
                print(f"  summary: {e['summary'][:300]}")
            if e.get("notes"):
                print(f"  notes: {e['notes']}")
        print(f"file: {MEM_PATH}")
        return 0

    if "--forget" in argv:
        which = argv[argv.index("--forget") + 1] if len(argv) > argv.index("--forget") + 1 else ""
        if which == "all":
            os.remove(MEM_PATH) if os.path.exists(MEM_PATH) else None
            print("memory wiped entirely")
        else:
            mem["channels"].pop(DM_CHANNEL, None)
            mem_save(mem)
            print(f"memory cleared for {DM_CHANNEL}")
        return 0

    if "--note" in argv:
        note = argv[argv.index("--note") + 1]
        for t in TARGETS:
            chan(mem, t["channel"])["notes"].append(note)
        mem_save(mem)
        print(f"note added: {note}")
        return 0

    if not key:
        print("error: no API key (export TOKENHARBOR_API_KEY=thk_live_...)", flush=True)
        return 3

    if "--summarize" in argv:
        for t in TARGETS:
            maybe_compress(mem, t["channel"], key, force=True)
        return 0

    if "--say" in argv:                  # test just the model, no Discord
        fake = argv[argv.index("--say") + 1]
        entry = {"messages": [{"id": "x", "author": "someone", "text": fake, "mine": False}],
                 "summary": "", "notes": []}
        print(repr(api_call(build_prompt(entry, "me"), key)))
        return 0

    dcmod = load_dc()
    try:
        d = dcmod.Discord()
    except Exception as exc:                                  # noqa: BLE001
        print(f"error: cannot reach Discord: {exc}", flush=True)
        return 3

    try:
        me = d.eval(ME_JS) or "?"
        my_uid = d.eval(MY_UID_JS) or ""
        log(f"connected as {me}")

        if "--verify" in argv:
            return verify_targets(d)

        if reply_now:
            handle(d, mem, key, TARGETS[0], me, dry=dry_all, force=True, my_uid=my_uid)
            return 0

        targets = list(TARGETS)
        if "--with-dm" in argv:
            targets.append(DM_TARGET)
        if "--with-server2" in argv:
            targets.append(SERVER2_TARGET)
        log(f"watching {[t['label'] for t in targets]}, every {POLL_SECONDS}s — mode: "
            f"{'DRY-RUN (nothing is sent; add --live to send)' if dry_all else 'LIVE (sending)'}")

        origin = d.eval("location.pathname") or ""
        turn = 0
        while True:
            try:
                target = targets[turn % len(targets)]
                turn += 1
                current = d.eval("location.pathname") or ""
                is_here = current.endswith(target["channel"])
                dry = dry_all
                if not is_here:
                    state = unread_state(d, target)
                    # only jump into the channel when something actually arrived
                    if state == "read":
                        time.sleep(POLL_SECONDS)
                        continue
                    if state == "absent" and turn % 6 != 0:
                        time.sleep(POLL_SECONDS)
                        continue
                if is_here:
                    handle(d, mem, key, target, me, dry, my_uid=my_uid)
                else:
                    handle(d, mem, key, target, me, dry, my_uid=my_uid)
                    if origin and not (d.eval("location.pathname") or "").endswith(origin.rsplit("/", 1)[-1]):
                        d.call("Page.navigate", url="https://discord.com" + origin)
                        time.sleep(0.5)
                maybe_compress(mem, target["channel"], key)
            except KeyboardInterrupt:
                log("stopped by Ctrl+C")
                return 0
            except Exception as exc:                          # noqa: BLE001
                log(f"loop error: {type(exc).__name__}: {exc}")
            time.sleep(POLL_SECONDS)
    finally:
        try:
            d.close()
        except Exception:                                     # noqa: BLE001
            pass


if __name__ == "__main__":
    sys.exit(main())
