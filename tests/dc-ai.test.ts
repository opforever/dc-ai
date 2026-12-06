import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  COMPRESS_AFTER,
  DM_CHANNEL,
  DM_TARGET,
  GUILD_CHANNEL,
  KEEP_RECENT,
  MAX_HISTORY,
  ONLY_CHANNEL,
  SERVER2_TARGET,
  buildPrompt,
  DcAiEngine,
  normalizeChatCompletionsUrl,
  parseDotEnv,
  sanitizeReply,
} from '../src/server/dcAiEngine.js';
import { createApp } from '../server.js';

test('normalizeChatCompletionsUrl handles base URLs and full endpoints', () => {
  assert.equal(
    normalizeChatCompletionsUrl('https://tokenharbor.ai/v1'),
    'https://tokenharbor.ai/v1/chat/completions',
  );
  assert.equal(
    normalizeChatCompletionsUrl('https://tokenharbor.ai/v1/'),
    'https://tokenharbor.ai/v1/chat/completions',
  );
  assert.equal(
    normalizeChatCompletionsUrl('https://tokenharbor.ai/v1/chat/completions'),
    'https://tokenharbor.ai/v1/chat/completions',
  );
});

test('DiscordRestTransport auto-falls back from Bot to raw user token on 401', async () => {
  const seenAuths: string[] = [];
  const mockFetch: typeof fetch = async (_input, init) => {
    const auth = String((init?.headers as Record<string, string>)?.Authorization || '');
    seenAuths.push(auth);
    if (auth.startsWith('Bot ')) {
      return new Response(JSON.stringify({ message: '401: Unauthorized' }), { status: 401 });
    }
    return new Response(JSON.stringify({ id: '888', username: 'useracct' }), { status: 200 });
  };

  const engine = new DcAiEngine({
    memoryFilePath: null,
    discordToken: 'user_raw_tok',
    fetchImpl: mockFetch,
  });
  await engine.ensureIdentity();
  assert.deepEqual(seenAuths.slice(0, 2), ['Bot user_raw_tok', 'user_raw_tok']);
  assert.equal(engine.config.me, 'useracct');
});

test('sanitizeReply strips me:/assistant: prefixes and surrounding quotes', () => {
  assert.equal(sanitizeReply('me: "yo whats good"'), 'yo whats good');
  assert.equal(sanitizeReply("Assistant: 'nah im busy'"), 'nah im busy');
  assert.equal(sanitizeReply('  "lol fr"  '), 'lol fr');
  assert.equal(sanitizeReply('bet'), 'bet');
});

test('buildPrompt interpolates persona, includes summary/notes, and slices to MAX_HISTORY', () => {
  const messages = Array.from({ length: 10 }, (_, idx) => ({
    id: String(idx + 1),
    author: idx % 2 === 0 ? 'zack' : 'opforever',
    text: `msg-${idx + 1}`,
    mine: idx % 2 === 1,
    ts: 1000 + idx,
  }));

  const prompt = buildPrompt(
    {
      messages,
      summary: 'we always play at 9pm',
      notes: ["he's my cousin, 17"],
      last_replied: '',
      archived: [],
      last_compress: 0,
      recent: [],
    },
    'opforever',
  );

  assert.equal(prompt.length, 3);
  assert.ok(prompt[0].content.includes('("opforever")'));
  assert.ok(prompt[1].content.includes('we always play at 9pm'));
  assert.ok(prompt[1].content.includes("he's my cousin, 17"));
  const userContent = prompt[2].content;
  assert.ok(!userContent.includes('msg-1\n'));
  assert.ok(userContent.includes(`msg-${10 - MAX_HISTORY + 1}`));
  assert.ok(userContent.includes('me: msg-10'));
});

test('memIngest deduplicates seen and archived messages and skips empty text', () => {
  const engine = new DcAiEngine({
    memoryFilePath: null,
    apiKey: '',
    seedInitialMessages: false,
  });

  const added1 = engine.memIngest(GUILD_CHANNEL, [
    { id: '1', author: 'zack', uid: '2', text: 'hi', ts: '', mine: false },
    { id: '1', author: 'zack', uid: '2', text: 'hi duplicate', ts: '', mine: false },
    { id: '2', author: 'zack', uid: '2', text: '', ts: '', mine: false },
  ]);
  assert.equal(added1, 1);

  engine.memory.channels[GUILD_CHANNEL].archived.push('3');
  const added2 = engine.memIngest(GUILD_CHANNEL, [
    { id: '3', author: 'zack', uid: '2', text: 'archived', ts: '', mine: false },
    { id: '4', author: 'zack', uid: '2', text: 'fresh', ts: '', mine: false },
  ]);
  assert.equal(added2, 1);
  assert.equal(engine.memory.channels[GUILD_CHANNEL].messages.length, 2);
});

test('maybeCompress compresses after COMPRESS_AFTER, respects cooldown, and supports runaway trim', async () => {
  let nowMs = 1_000_000;
  const engine = new DcAiEngine({
    memoryFilePath: null,
    apiKey: '',
    now: () => nowMs,
    seedInitialMessages: false,
  });

  const msgs = Array.from({ length: COMPRESS_AFTER + 5 }, (_, i) => ({
    id: `m-${i}`,
    author: 'zack',
    uid: '2',
    text: `turn number ${i}`,
    ts: '',
    mine: i % 2 === 1,
  }));
  engine.memIngest(GUILD_CHANNEL, msgs);

  const res1 = await engine.maybeCompress(GUILD_CHANNEL, false);
  assert.equal(res1.compressed, true);
  assert.equal(engine.memory.channels[GUILD_CHANNEL].messages.length, KEEP_RECENT);
  assert.equal(
    engine.memory.channels[GUILD_CHANNEL].archived.length,
    COMPRESS_AFTER + 5 - KEEP_RECENT,
  );
  assert.ok(engine.memory.channels[GUILD_CHANNEL].summary.length > 0);

  // Add enough messages again within 90s cooldown -> skipped
  const more = Array.from({ length: COMPRESS_AFTER + 2 }, (_, i) => ({
    id: `n-${i}`,
    author: 'zack',
    uid: '2',
    text: `extra ${i}`,
    ts: '',
    mine: false,
  }));
  engine.memIngest(GUILD_CHANNEL, more);
  const resCooldown = await engine.maybeCompress(GUILD_CHANNEL, false);
  assert.equal(resCooldown.compressed, false);
  assert.equal(resCooldown.reason, 'cooldown');

  // Runaway > 600 triggers hard trim even during cooldown
  const runaway = Array.from({ length: 620 }, (_, i) => ({
    id: `r-${i}`,
    author: 'zack',
    uid: '2',
    text: `spam ${i}`,
    ts: '',
    mine: false,
  }));
  engine.memIngest(GUILD_CHANNEL, runaway);
  const resTrim = await engine.maybeCompress(GUILD_CHANNEL, false);
  assert.equal(resTrim.compressed, true);
  assert.equal(resTrim.trimmed, true);
  assert.equal(engine.memory.channels[GUILD_CHANNEL].messages.length, KEEP_RECENT);
});

test('handleTarget respects dry-run vs live, quoted replies, and dedupe guards', async () => {
  let nowMs = 5_000_000;
  const engine = new DcAiEngine({
    memoryFilePath: null,
    apiKey: '',
    now: () => nowMs,
    seedInitialMessages: false,
  });

  const m1 = engine.injectMessage(GUILD_CHANNEL, 'zack', 'yo u free?', false);

  // Dry-run drafts without posting
  const dryRes = await engine.handleTarget(ONLY_CHANNEL);
  assert.equal(dryRes.status, 'drafted');
  assert.ok(dryRes.reply && dryRes.reply.length > 0);
  assert.equal(engine.channels[GUILD_CHANNEL].length, 1);

  // Repeat poll on same message is skipped via last_seen
  const repeatDry = await engine.handleTarget(ONLY_CHANNEL);
  assert.equal(repeatDry.status, 'already_handled');

  // Force reply in live mode with quote enabled
  engine.config.dryRun = false;
  engine.config.quote = true;
  const liveRes = await engine.handleTarget(ONLY_CHANNEL, { force: true });
  assert.equal(liveRes.status, 'sent');
  assert.equal(liveRes.quoted, true);
  assert.equal(engine.channels[GUILD_CHANNEL].length, 2);
  const posted = engine.channels[GUILD_CHANNEL][1];
  assert.equal(posted.mine, true);
  assert.equal(posted.replyToId, m1.id);

  // Duplicate text within 120s is ignored via recent digest
  nowMs += 10_000;
  engine.injectMessage(GUILD_CHANNEL, 'zack', 'yo u free?', false);
  const dupRes = await engine.handleTarget(ONLY_CHANNEL);
  assert.equal(dupRes.status, 'recent_duplicate');

  // After 120s window, same text gets answered (without quote when quote=false)
  nowMs += 130_000;
  engine.config.quote = false;
  engine.injectMessage(GUILD_CHANNEL, 'zack', 'yo u free?', false);
  const plainRes = await engine.handleTarget(ONLY_CHANNEL);
  assert.equal(plainRes.status, 'sent');
  assert.equal(plainRes.quoted, false);
  assert.equal(
    engine.channels[GUILD_CHANNEL][engine.channels[GUILD_CHANNEL].length - 1]
      .replyToId,
    undefined,
  );
});

test('addNote and forgetMemory work per-channel and across all targets', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-ai-test-'));
  const memPath = path.join(tmpDir, 'memory.json');

  try {
    const engine = new DcAiEngine({
      memoryFilePath: memPath,
      apiKey: '',
      seedInitialMessages: true,
    });

    engine.addNote("he's my cousin, 17", DM_CHANNEL);
    assert.deepEqual(engine.memory.channels[DM_CHANNEL].notes, [
      "he's my cousin, 17",
    ]);

    engine.addNote('global rule', 'all');
    assert.ok(engine.memory.channels[GUILD_CHANNEL].notes.includes('global rule'));
    assert.ok(engine.memory.channels[DM_CHANNEL].notes.includes('global rule'));
    assert.ok(
      engine.memory.channels[SERVER2_TARGET.channel].notes.includes('global rule'),
    );

    // Verify persistence reloads from disk
    const reloaded = new DcAiEngine({ memoryFilePath: memPath, apiKey: '' });
    assert.ok(reloaded.memory.channels[DM_CHANNEL].notes.includes("he's my cousin, 17"));

    // Forget single channel
    reloaded.forgetMemory(DM_CHANNEL);
    assert.equal(reloaded.memory.channels[DM_CHANNEL], undefined);
    assert.ok(reloaded.memory.channels[GUILD_CHANNEL]);

    // Forget all
    reloaded.forgetMemory('all');
    assert.deepEqual(reloaded.memory.channels, {});
    assert.equal(fs.existsSync(memPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TokenHarbor API integration uses Bearer token and sanitizes output', async () => {
  let capturedUrl = '';
  let capturedAuth = '';
  const mockFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedAuth = String(
      (init?.headers as Record<string, string>)?.Authorization || '',
    );
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'me: "yo pull up in 5"' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const engine = new DcAiEngine({
    memoryFilePath: null,
    apiKey: 'thk_test_123',
    fetchImpl: mockFetch,
  });

  const out = await engine.sayTest('u coming?');
  assert.ok(capturedUrl.includes('/v1/chat/completions'));
  assert.equal(capturedAuth, 'Bearer thk_test_123');
  assert.equal(out.mode, 'tokenharbor');
  assert.equal(out.reply, 'yo pull up in 5');
});

test('DiscordRestTransport reads real Discord messages and sends quoted replies via Discord API v10', async () => {
  const calls: Array<{ url: string; method: string; auth: string; body?: unknown }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method || 'GET';
    const headers = (init?.headers || {}) as Record<string, string>;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, auth: headers.Authorization || '', body });

    if (url.endsWith('/users/@me')) {
      return new Response(
        JSON.stringify({ id: '777000111', username: 'realbot', global_name: 'RealUser' }),
        { status: 200 },
      );
    }
    if (url.endsWith(`/channels/${GUILD_CHANNEL}`)) {
      return new Response(
        JSON.stringify({ id: GUILD_CHANNEL, name: 'yap', last_message_id: '9002' }),
        { status: 200 },
      );
    }
    if (url.includes(`/channels/${GUILD_CHANNEL}/messages?limit=50`)) {
      return new Response(
        JSON.stringify([
          {
            id: '9002',
            content: 'yo u joining?',
            timestamp: '2026-12-05T20:00:00.000Z',
            author: { id: '555', username: 'zack' },
          },
          {
            id: '9001',
            content: 'earlier msg',
            timestamp: '2026-12-05T19:59:00.000Z',
            author: { id: '777000111', username: 'realbot' },
          },
        ]),
        { status: 200 },
      );
    }
    if (url.endsWith(`/channels/${GUILD_CHANNEL}/messages`) && method === 'POST') {
      return new Response(JSON.stringify({ id: '9003' }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const engine = new DcAiEngine({
    memoryFilePath: null,
    apiKey: '',
    discordToken: 'my_discord_token',
    fetchImpl: mockFetch,
  });

  assert.equal(engine.getTransportKind(), 'discord-api');
  engine.config.dryRun = false;
  engine.config.quote = true;

  const verify = await engine.verifyTargets();
  assert.equal(verify[0].ok, true);
  assert.equal(verify[0].composerLabel, 'Message #yap');
  assert.equal(engine.config.me, 'RealUser');

  const sent = await engine.handleTarget(ONLY_CHANNEL, { force: true });
  assert.equal(sent.status, 'sent');
  assert.equal(sent.transport, 'discord-api');
  assert.equal(sent.sentMessageId, '9003');
  assert.equal(sent.quoted, true);

  const postCall = calls.find(
    (c) => c.method === 'POST' && c.url.includes(`/channels/${GUILD_CHANNEL}/messages`),
  );
  assert.ok(postCall);
  assert.equal(postCall.auth, 'Bot my_discord_token');
  assert.deepEqual(
    (postCall.body as { message_reference?: unknown }).message_reference,
    {
      message_id: '9002',
      channel_id: GUILD_CHANNEL,
      fail_if_not_exists: false,
    },
  );
});

test('Express HTTP API endpoints work end-to-end', async () => {
  const { app, stopPolling } = createApp({
    memoryFilePath: null,
    apiKey: '',
    discordToken: '',
    discordCdpUrl: '',
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.dryRun, true);
    assert.equal(health.transport, 'simulator');

    const verify = await fetch(`${base}/api/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).then((r) => r.json());
    assert.equal(verify.results.length, 1);
    assert.equal(verify.results[0].ok, true);

    const say = await fetch(`${base}/api/say`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'lol' }),
    }).then((r) => r.json());
    assert.ok(say.reply.length > 0);

    await fetch(`${base}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dryRun: false, withDm: true }),
    });

    await fetch(`${base}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channelId: DM_TARGET.channel,
        author: 'cousin',
        text: 'where u at?',
      }),
    });

    const replyNow = await fetch(`${base}/api/reply-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: DM_TARGET.channel }),
    }).then((r) => r.json());
    assert.equal(replyNow.result.status, 'sent');
    assert.equal(replyNow.result.quoted, true);

    await fetch(`${base}/api/note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'test note', channelId: DM_TARGET.channel }),
    });

    const summarized = await fetch(`${base}/api/summarize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: DM_TARGET.channel }),
    }).then((r) => r.json());
    assert.ok(summarized.state);

    const forgotten = await fetch(`${base}/api/forget`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'all' }),
    }).then((r) => r.json());
    assert.ok(Array.isArray(forgotten.cleared));

    const updatedCfg = await fetch(`${base}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        temperature: 0.4,
        maxTokens: 250,
        pollSeconds: 5,
        maxHistory: 10,
      }),
    }).then((r) => r.json());
    assert.equal(updatedCfg.apiUrl, 'https://api.openai.com/v1/chat/completions');
    assert.equal(updatedCfg.model, 'gpt-4o-mini');
    assert.equal(updatedCfg.config.temperature, 0.4);
    assert.equal(updatedCfg.config.pollSeconds, 5);

    const addedTarget = await fetch(`${base}/api/targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'upsert',
        label: 'general',
        displayName: '#general',
        channel: '999888777666',
        guild: '111222333444',
      }),
    }).then((r) => r.json());
    assert.ok(addedTarget.state.targets.some((t: { channel: string }) => t.channel === '999888777666'));

    const removedTarget = await fetch(`${base}/api/targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remove', channel: '999888777666' }),
    }).then((r) => r.json());
    assert.ok(!removedTarget.state.targets.some((t: { channel: string }) => t.channel === '999888777666'));

    const reset = await fetch(`${base}/api/reset-settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).then((r) => r.json());
    assert.equal(reset.config.pollSeconds, 2);
  } finally {
    stopPolling();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('verifyTargets and syncChannel do not poison pollTick unreadState before reply', async () => {
  let latestId = '9502';
  let messagesPayload: Array<{
    id: string;
    content: string;
    timestamp: string;
    author: { id: string; username: string; global_name?: string };
  }> = [
    {
      id: '9502',
      content: 'anyone around?',
      timestamp: '2026-12-06T04:00:00.000Z',
      author: { id: '555', username: 'hamdan' },
    },
  ];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method || 'GET';

    if (url.endsWith('/users/@me')) {
      return new Response(
        JSON.stringify({ id: '777000111', username: 'realbot', global_name: 'KashMala' }),
        { status: 200 },
      );
    }
    if (url.endsWith(`/channels/${GUILD_CHANNEL}`)) {
      return new Response(
        JSON.stringify({ id: GUILD_CHANNEL, name: 'general', last_message_id: latestId }),
        { status: 200 },
      );
    }
    if (url.includes(`/channels/${GUILD_CHANNEL}/messages?limit=50`)) {
      return new Response(JSON.stringify(messagesPayload), { status: 200 });
    }
    if (url.endsWith(`/channels/${GUILD_CHANNEL}/messages`) && method === 'POST') {
      latestId = '9503';
      messagesPayload = [
        {
          id: '9503',
          content: 'yeah im here',
          timestamp: '2026-12-06T04:00:02.000Z',
          author: { id: '777000111', username: 'realbot', global_name: 'KashMala' },
        },
        ...messagesPayload,
      ];
      return new Response(JSON.stringify({ id: '9503' }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const engine = new DcAiEngine({
    memoryFilePath: null,
    apiKey: '',
    discordToken: 'my_discord_token',
    fetchImpl: mockFetch,
  });
  engine.config.dryRun = false;

  const verify = await engine.verifyTargets();
  assert.equal(verify[0].ok, true);
  assert.equal(verify[0].unread, 'unread');
  assert.equal(engine.unreadChannels.has(GUILD_CHANNEL), true);

  await engine.syncChannel(GUILD_CHANNEL);
  assert.equal(await engine.unreadStateAsync(ONLY_CHANNEL), 'unread');

  const tick1 = await engine.pollTick();
  assert.equal(tick1.length, 1);
  assert.equal(tick1[0].status, 'sent');
  assert.equal(engine.unreadChannels.has(GUILD_CHANNEL), false);
  assert.equal(await engine.unreadStateAsync(ONLY_CHANNEL), 'read');

  const tick2 = await engine.pollTick();
  assert.equal(tick2.length, 0);
});

test('DiscordRestTransport retries once on HTTP 429 using retry_after', async () => {
  let channelCalls = 0;
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/users/@me')) {
      return new Response(
        JSON.stringify({ id: '777000111', username: 'realbot' }),
        { status: 200 },
      );
    }
    if (url.endsWith(`/channels/${GUILD_CHANNEL}/messages?limit=50`)) {
      channelCalls += 1;
      if (channelCalls === 1) {
        return new Response(
          JSON.stringify({ message: 'You are being rate limited.', retry_after: 0.05 }),
          { status: 429, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const engine = new DcAiEngine({
    memoryFilePath: null,
    apiKey: '',
    discordToken: 'my_discord_token',
    fetchImpl: mockFetch,
  });

  const msgs = await engine.syncChannel(GUILD_CHANNEL);
  assert.equal(channelCalls, 2);
  assert.deepEqual(msgs, []);
});

test('pollTick marks empty trailing join/system messages checked after handling prior text', async () => {
  let msgReads = 0;
  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/users/@me')) {
      return new Response(
        JSON.stringify({ id: '777000111', username: 'realbot', global_name: 'KashMala' }),
        { status: 200 },
      );
    }
    if (url.endsWith(`/channels/${GUILD_CHANNEL}`)) {
      return new Response(
        JSON.stringify({ id: GUILD_CHANNEL, name: 'general', last_message_id: '9602' }),
        { status: 200 },
      );
    }
    if (url.includes(`/channels/${GUILD_CHANNEL}/messages?limit=50`)) {
      msgReads += 1;
      return new Response(
        JSON.stringify([
          {
            id: '9602',
            content: '',
            timestamp: '2026-12-06T04:01:00.000Z',
            author: { id: '555', username: 'hamdan' },
          },
          {
            id: '9601',
            content: 'earlier own reply',
            timestamp: '2026-12-06T04:00:00.000Z',
            author: { id: '777000111', username: 'realbot', global_name: 'KashMala' },
          },
        ]),
        { status: 200 },
      );
    }
    return new Response('not found', { status: 404 });
  };

  const engine = new DcAiEngine({
    memoryFilePath: null,
    apiKey: '',
    discordToken: 'my_discord_token',
    fetchImpl: mockFetch,
  });

  const tick1 = await engine.pollTick();
  assert.equal(tick1.length, 1);
  assert.equal(tick1[0].status, 'skipped_own');
  assert.equal(await engine.unreadStateAsync(ONLY_CHANNEL), 'read');

  const tick2 = await engine.pollTick();
  assert.equal(tick2.length, 0);
  assert.equal(msgReads, 1);
});

test('parseDotEnv parses key/value pairs, strips quotes, and ignores comments', () => {
  const parsed = parseDotEnv(`
# Comment line
TOKENHARBOR_API_KEY="thk_abc_123"
DISCORD_TOKEN='user_tok_xyz'
export DISCORD_TOKEN_TYPE=user
EMPTY_VAL=
`);
  assert.deepEqual(parsed, {
    TOKENHARBOR_API_KEY: 'thk_abc_123',
    DISCORD_TOKEN: 'user_tok_xyz',
    DISCORD_TOKEN_TYPE: 'user',
    EMPTY_VAL: '',
  });
});


