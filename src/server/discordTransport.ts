import type {
  DiscordMessage,
  DiscordTarget,
  FetchLike,
  VerifyResult,
} from './dcAiEngine.js';

export type DiscordTransportKind = 'discord-api' | 'cdp' | 'simulator';

export interface DiscordTransport {
  readonly kind: DiscordTransportKind;
  fetchIdentity(): Promise<{ me: string; myUid: string } | null>;
  resolveDmChannel?(recipientId: string): Promise<string | null>;
  unreadState(target: DiscordTarget): Promise<'unread' | 'read' | 'absent'>;
  readMessages(
    target: DiscordTarget,
    identity: { me: string; myUid: string },
  ): Promise<DiscordMessage[]>;
  sendMessage(
    target: DiscordTarget,
    text: string,
    replyToId?: string,
  ): Promise<{ id: string; quoted: boolean }>;
  verifyTarget(
    target: DiscordTarget,
    identity: { me: string; myUid: string },
  ): Promise<VerifyResult>;
  markChecked?(channelId: string, messageId: string): void;
}

const DISCORD_API_BASE = 'https://discord.com/api/v10';

interface DiscordApiMessage {
  id: string;
  content: string;
  timestamp: string;
  author?: {
    id?: string;
    username?: string;
    global_name?: string | null;
  };
  referenced_message?: {
    id?: string;
    content?: string;
    author?: {
      username?: string;
      global_name?: string | null;
    };
  } | null;
}

export class DiscordRestTransport implements DiscordTransport {
  public readonly kind: DiscordTransportKind = 'discord-api';
  private token: string;
  private tokenType: 'bot' | 'user' | 'auto';
  private detectedScheme: 'bot' | 'user' | null = null;
  private fetchImpl: FetchLike;
  private lastKnownMessageId = new Map<string, string>();

  constructor(options: {
    token: string;
    tokenType?: string;
    fetchImpl?: FetchLike;
  }) {
    this.token = options.token.trim().replace(/^["']|["']$/g, '');
    const explicit = options.tokenType?.trim().toLowerCase();
    this.tokenType =
      explicit === 'user' ? 'user' : explicit === 'bot' ? 'bot' : 'auto';
    if (this.tokenType !== 'auto') {
      this.detectedScheme = this.tokenType;
    }
    this.fetchImpl = options.fetchImpl || fetch;
  }

  private authHeaderFor(scheme: 'bot' | 'user'): string {
    if (/^(Bot|Bearer)\s+/i.test(this.token)) {
      return this.token;
    }
    return scheme === 'user' ? this.token : `Bot ${this.token}`;
  }

  private async request<T>(
    apiPath: string,
    init: RequestInit = {},
  ): Promise<T> {
    const firstScheme: 'bot' | 'user' =
      this.detectedScheme ?? (this.tokenType === 'user' ? 'user' : 'bot');

    const doFetch = (scheme: 'bot' | 'user') =>
      this.fetchImpl(`${DISCORD_API_BASE}${apiPath}`, {
        ...init,
        headers: {
          Authorization: this.authHeaderFor(scheme),
          'Content-Type': 'application/json',
          ...(init.headers || {}),
        },
      });

    const getActiveScheme = () =>
      this.detectedScheme ?? (this.tokenType === 'user' ? 'user' : 'bot');

    let resp = await doFetch(firstScheme);

    // If tokenType is auto and Bot <token> gets 401, retry as raw user token
    if (
      resp.status === 401 &&
      this.tokenType === 'auto' &&
      this.detectedScheme === null &&
      !/^(Bot|Bearer)\s+/i.test(this.token)
    ) {
      const altScheme: 'bot' | 'user' = firstScheme === 'bot' ? 'user' : 'bot';
      const altResp = await doFetch(altScheme);
      if (altResp.ok || altResp.status !== 401) {
        this.detectedScheme = altScheme;
        resp = altResp;
      }
    } else if (resp.ok && this.detectedScheme === null) {
      this.detectedScheme = firstScheme;
    }

    if (resp.status === 429) {
      let retryAfterSec = Number(resp.headers.get('retry-after') || '0');
      const bodyText = await resp.text().catch(() => '');
      if (!Number.isFinite(retryAfterSec) || retryAfterSec <= 0) {
        try {
          const parsed = JSON.parse(bodyText) as { retry_after?: number };
          if (typeof parsed.retry_after === 'number') {
            retryAfterSec = parsed.retry_after;
          }
        } catch {
          // Ignore malformed rate-limit JSON
        }
      }
      const waitMs = Math.min(
        5000,
        Math.max(250, Math.ceil((retryAfterSec || 1) * 1000)),
      );
      await new Promise((r) => setTimeout(r, waitMs));
      resp = await doFetch(getActiveScheme());
    }

    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      throw new Error(`Discord API ${resp.status}: ${body.slice(0, 180)}`);
    }
    return (await resp.json()) as T;
  }

  public async fetchIdentity(): Promise<{ me: string; myUid: string } | null> {
    const user = await this.request<{
      id: string;
      username: string;
      global_name?: string | null;
    }>('/users/@me');
    return {
      me: user.global_name || user.username,
      myUid: user.id,
    };
  }

  public async resolveDmChannel(recipientId: string): Promise<string | null> {
    if (!recipientId) return null;
    try {
      const dm = await this.request<{ id?: string }>('/users/@me/channels', {
        method: 'POST',
        body: JSON.stringify({ recipient_id: recipientId }),
      });
      return dm.id || null;
    } catch {
      return null;
    }
  }

  public async unreadState(
    target: DiscordTarget,
  ): Promise<'unread' | 'read' | 'absent'> {
    try {
      const ch = await this.request<{ id: string; last_message_id?: string | null }>(
        `/channels/${target.channel}`,
      );
      if (!ch.last_message_id) return 'read';
      const seen = this.lastKnownMessageId.get(target.channel);
      return seen === ch.last_message_id ? 'read' : 'unread';
    } catch {
      return 'absent';
    }
  }

  public markChecked(channelId: string, messageId: string): void {
    if (messageId) {
      this.lastKnownMessageId.set(channelId, messageId);
    }
  }

  public async readMessages(
    target: DiscordTarget,
    identity: { me: string; myUid: string },
  ): Promise<DiscordMessage[]> {
    const raw = await this.request<DiscordApiMessage[]>(
      `/channels/${target.channel}/messages?limit=50`,
    );
    const chronological = [...raw].reverse();
    return chronological.map((m) => {
      const uid = m.author?.id || '';
      const author =
        m.author?.global_name || m.author?.username || 'unknown';
      return {
        id: m.id,
        author,
        uid,
        text: m.content || '',
        ts: m.timestamp,
        mine: identity.myUid ? uid === identity.myUid : author === identity.me,
        ...(m.referenced_message?.id
          ? {
              replyToId: m.referenced_message.id,
              replyToAuthor:
                m.referenced_message.author?.global_name ||
                m.referenced_message.author?.username ||
                'user',
              replyToText: (m.referenced_message.content || '').slice(0, 80),
            }
          : {}),
      };
    });
  }

  public async sendMessage(
    target: DiscordTarget,
    text: string,
    replyToId?: string,
  ): Promise<{ id: string; quoted: boolean }> {
    const payload: Record<string, unknown> = { content: text };
    if (replyToId) {
      payload.message_reference = {
        message_id: replyToId,
        channel_id: target.channel,
        fail_if_not_exists: false,
      };
    }
    const sent = await this.request<{ id: string }>(
      `/channels/${target.channel}/messages`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
    this.lastKnownMessageId.set(target.channel, sent.id);
    return { id: sent.id, quoted: Boolean(replyToId) };
  }

  public async verifyTarget(
    target: DiscordTarget,
    identity: { me: string; myUid: string },
  ): Promise<VerifyResult> {
    try {
      const ch = await this.request<{
        id: string;
        name?: string;
        recipients?: Array<{ username?: string }>;
      }>(`/channels/${target.channel}`);
      const msgs = await this.readMessages(target, identity);
      const unread = await this.unreadState(target);
      const chName =
        ch.name || ch.recipients?.[0]?.username || target.label;
      return {
        label: target.label,
        channel: target.channel,
        ok: true,
        composerLabel: `Message ${ch.name ? '#' : '@'}${chName}`,
        renderedRows: msgs.length,
        unread,
      };
    } catch (err) {
      return {
        label: target.label,
        channel: target.channel,
        ok: false,
        composerLabel:
          err instanceof Error ? err.message : 'Discord channel unreachable',
        renderedRows: 0,
        unread: 'absent',
      };
    }
  }
}

const MESSAGES_JS = `(() => {
  const rows=[...document.querySelectorAll('[data-list-id="chat-messages"] > *')];
  const out=[]; let author="", uid="";
  for (const r of rows) {
    const h3=r.querySelector('h3');
    if (h3) {
      const un=h3.querySelector('[class*="username"]');
      author=((un?un.innerText:h3.innerText)||"").split("\\n")[0].replace(/\\u00a0/g," ").trim();
    }
    const img=r.querySelector('img');
    const m=img && img.src ? img.src.match(/avatars\\/(\\d+)/) : null;
    if (m) uid=m[1];
    const c=r.querySelector('[id^="message-content-"]');
    if (!c) continue;
    const t=r.querySelector('time');
    out.push({id:(r.id||"").split("-").pop(), author, uid,
              text:(c.innerText||"").trim(), ts:t?t.getAttribute("datetime"):""});
  }
  return JSON.stringify(out);
})()`;

const MY_UID_JS = `(() => {
  const img=document.querySelector('[class*="panels"] img, [class*="panels"] [class*="avatar"] img');
  if(!img || !img.src) return "";
  return ((img.src.match(/avatars\\/(\\d+)/)||[])[1]) || "";
})()`;

const ME_JS = `(() => {
  const me=document.querySelector('[class*="panels"] [class*="nameTag"]');
  return me ? (me.innerText||"").split("\\n")[0].replace(/\\u00a0/g," ").trim() : "";
})()`;

const AREA_JS = `(() => {
  const a=document.querySelector('[class*="channelTextArea"], form [class*="textArea"]');
  return a ? (a.innerText||"").replace(/\\n/g,"|").trim() : "";
})()`;

export class DiscordCdpTransport implements DiscordTransport {
  public readonly kind: DiscordTransportKind = 'cdp';
  private cdpUrl: string;
  private fetchImpl: FetchLike;
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  constructor(cdpUrl: string, fetchImpl?: FetchLike) {
    this.cdpUrl = cdpUrl.replace(/\/$/, '');
    this.fetchImpl = fetchImpl || fetch;
  }

  private async ensureConnected(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    const resp = await this.fetchImpl(`${this.cdpUrl}/json/list`);
    if (!resp.ok) {
      throw new Error(`CDP HTTP ${resp.status}`);
    }
    const targets = (await resp.json()) as Array<{
      type?: string;
      url?: string;
      webSocketDebuggerUrl?: string;
    }>;
    const page =
      targets.find(
        (t) =>
          t.type === 'page' &&
          t.url?.includes('discord.com') &&
          t.webSocketDebuggerUrl,
      ) || targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!page?.webSocketDebuggerUrl) {
      throw new Error('No Discord page found on CDP target');
    }

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener(
        'error',
        () => reject(new Error('Failed to connect to Discord CDP WebSocket')),
        { once: true },
      );
    });
    ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (typeof msg.id !== 'number') return;
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        waiter.reject(new Error(msg.error.message || 'CDP error'));
      } else {
        waiter.resolve(msg.result);
      }
    });
    ws.addEventListener('close', () => {
      this.ws = null;
      for (const [, waiter] of this.pending) {
        waiter.reject(new Error('CDP WebSocket closed'));
      }
      this.pending.clear();
    });
    this.ws = ws;
  }

  private async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    await this.ensureConnected();
    const id = this.nextId++;
    return await new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.ws!.send(JSON.stringify({ id, method, params }));
    });
  }

  private async evalJs<T = unknown>(expression: string): Promise<T> {
    const res = await this.call<{ result?: { value?: T } }>('Runtime.evaluate', {
      expression,
      returnByValue: true,
    });
    return res.result?.value as T;
  }

  private async navigate(url: string, wantEnd: string): Promise<boolean> {
    const cur = (await this.evalJs<string>('location.pathname')) || '';
    if (cur.endsWith(wantEnd)) return true;
    await this.call('Page.navigate', { url });
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const p = (await this.evalJs<string>('location.pathname')) || '';
      if (p.endsWith(wantEnd)) return true;
    }
    return false;
  }

  public async fetchIdentity(): Promise<{ me: string; myUid: string } | null> {
    const me = (await this.evalJs<string>(ME_JS)) || '?';
    const myUid = (await this.evalJs<string>(MY_UID_JS)) || '';
    return { me, myUid };
  }

  public async unreadState(
    target: DiscordTarget,
  ): Promise<'unread' | 'read' | 'absent'> {
    const sel =
      target.label === 'dm'
        ? `a[href="/channels/@me/${target.channel}"]`
        : `a[href="/channels/${target.guild}/${target.channel}"]`;
    const state = await this.evalJs<'unread' | 'read' | 'absent'>(
      `(() => {const a=document.querySelector('${sel}');
        if (!a) return 'absent';
        return a.querySelector('[class*="numberBadge"]') ? 'unread' : 'read';})()`,
    );
    return state || 'absent';
  }

  public async readMessages(
    target: DiscordTarget,
    identity: { me: string; myUid: string },
  ): Promise<DiscordMessage[]> {
    await this.navigate(
      `https://discord.com/channels/${target.path}`,
      target.channel,
    );
    const raw = (await this.evalJs<string>(MESSAGES_JS)) || '[]';
    const parsed = JSON.parse(raw) as Array<{
      id: string;
      author: string;
      uid: string;
      text: string;
      ts: string;
    }>;
    return parsed.map((m) => ({
      ...m,
      mine:
        identity.myUid && m.uid
          ? m.uid === identity.myUid
          : m.author === identity.me,
    }));
  }

  private async quoteReply(msgId: string): Promise<boolean> {
    const raw = await this.evalJs<string>(
      `(() => {
        const r=[...document.querySelectorAll('[data-list-id="chat-messages"] > *')]
          .find(e=>(e.id||'').endsWith('-${msgId}'));
        if(!r) return '';
        r.scrollIntoView({block:'nearest'});
        const b=r.getBoundingClientRect();
        return JSON.stringify({x:Math.round(b.x+b.width/2), y:Math.round(b.y+b.height/2)});
      })()`,
    );
    if (!raw) return false;
    const pos = JSON.parse(raw) as { x: number; y: number };
    await this.call('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: pos.x,
      y: pos.y,
      buttons: 0,
    });
    await this.call('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: pos.x,
      y: pos.y,
      button: 'right',
      buttons: 2,
      clickCount: 1,
    });
    await this.call('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: pos.x,
      y: pos.y,
      button: 'right',
      buttons: 0,
      clickCount: 1,
    });
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const clicked = await this.evalJs<string>(
        `(() => {const it=[...document.querySelectorAll('[role=menuitem]')]
          .find(e=>(e.innerText||'').trim().split("\\n")[0]==='Reply');
          if(!it) return 'no'; it.click(); return 'ok';})()`,
      );
      if (clicked === 'ok') {
        for (let j = 0; j < 10; j++) {
          await new Promise((r) => setTimeout(r, 150));
          const area = (await this.evalJs<string>(AREA_JS)) || '';
          if (area.toLowerCase().includes('replying to')) return true;
        }
      }
    }
    return false;
  }

  public async sendMessage(
    target: DiscordTarget,
    text: string,
    replyToId?: string,
  ): Promise<{ id: string; quoted: boolean }> {
    await this.navigate(
      `https://discord.com/channels/${target.path}`,
      target.channel,
    );
    const quoted = replyToId ? await this.quoteReply(replyToId) : false;
    await this.evalJs(
      `(() => {const c=document.querySelector('[role=textbox][contenteditable=true]'); if(c) c.focus();})()`,
    );
    await this.call('Input.insertText', { text });
    await this.call('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await this.call('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    return { id: String(Date.now()), quoted };
  }

  public async verifyTarget(
    target: DiscordTarget,
    identity: { me: string; myUid: string },
  ): Promise<VerifyResult> {
    try {
      const ok = await this.navigate(
        `https://discord.com/channels/${target.path}`,
        target.channel,
      );
      const label =
        (await this.evalJs<string>(
          `(()=>{const c=document.querySelector('[role=textbox][contenteditable=true]');
            return c?c.getAttribute('aria-label'):'';})()`,
        )) || '';
      const msgs = await this.readMessages(target, identity);
      const good = ok && label.toLowerCase().startsWith('message');
      return {
        label: target.label,
        channel: target.channel,
        ok: good,
        composerLabel: label || 'no composer',
        renderedRows: msgs.length,
        unread: await this.unreadState(target),
      };
    } catch (err) {
      return {
        label: target.label,
        channel: target.channel,
        ok: false,
        composerLabel: err instanceof Error ? err.message : 'CDP error',
        renderedRows: 0,
        unread: 'absent',
      };
    }
  }
}
