import fs from 'node:fs';
import path from 'node:path';
import {
  DiscordCdpTransport,
  DiscordRestTransport,
  type DiscordTransport,
  type DiscordTransportKind,
} from './discordTransport.js';

export function parseDotEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).replace(/^export\s+/, '').trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function loadLocalDotEnv(): void {
  if (process.argv.includes('--test')) return;
  try {
    const envPath = path.join(process.cwd(), '.env');
    if (!fs.existsSync(envPath)) return;
    const parsed = parseDotEnv(fs.readFileSync(envPath, 'utf-8'));
    for (const [k, v] of Object.entries(parsed)) {
      if (process.env[k] === undefined) {
        process.env[k] = v;
      }
    }
  } catch {
    // Ignore unreadable .env
  }
}

loadLocalDotEnv();

export function normalizeChatCompletionsUrl(rawUrl?: string): string {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return 'https://tokenharbor.ai/v1/chat/completions';
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  if (trimmed.endsWith('/v1')) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

export const API_URL = normalizeChatCompletionsUrl(
  process.env.TOKENHARBOR_API_URL,
);
export const DEFAULT_MODEL =
  process.env.TOKENHARBOR_MODEL || 'deepseek-v4.1-flash:free';

export const DM_CHANNEL = process.env.DISCORD_DM_CHANNEL_ID || '1529899278321844346';
export const DM_USER =
  process.env.DISCORD_DM_USER_ID ||
  process.env.DISCORD_USER_ID ||
  '1517242105477595271';
export const GUILD_ID = process.env.DISCORD_GUILD_ID || '1394693679096004668';
export const GUILD_CHANNEL = process.env.DISCORD_CHANNEL_ID || '1507432167360434329';
export const GUILD2_ID = process.env.DISCORD_GUILD2_ID || '1537857640645005345';
export const GUILD2_CHANNEL = process.env.DISCORD_GUILD2_CHANNEL_ID || '1537857641844441150';

export const POLL_SECONDS = 2;
export const MAX_HISTORY = 6;
export const COMPRESS_AFTER = 80;
export const KEEP_RECENT = 25;
export const ARCHIVED_CAP = 3000;

export const PERSONA = `You are a real person ("{me}") chatting on Discord. Not a bot, not an assistant.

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
`;

export interface DiscordTarget {
  label: string;
  displayName: string;
  channel: string;
  path: string;
  user: string;
  guild: string;
  isBuiltin?: boolean;
  enabled?: boolean;
}

export const ONLY_CHANNEL: DiscordTarget = {
  label: 'robloxistan',
  displayName: '#yap (robloxistan)',
  channel: GUILD_CHANNEL,
  path: `${GUILD_ID}/${GUILD_CHANNEL}`,
  user: '',
  guild: GUILD_ID,
  isBuiltin: true,
};

export const DM_TARGET: DiscordTarget = {
  label: 'dm',
  displayName: `DM (${DM_USER})`,
  channel: DM_CHANNEL,
  path: `@me/${DM_CHANNEL}`,
  user: DM_USER,
  guild: '',
  isBuiltin: true,
};

export const SERVER2_TARGET: DiscordTarget = {
  label: 'server2',
  displayName: 'Server 2',
  channel: GUILD2_CHANNEL,
  path: `${GUILD2_ID}/${GUILD2_CHANNEL}`,
  user: '',
  guild: GUILD2_ID,
  isBuiltin: true,
};

export const ALL_TARGETS: DiscordTarget[] = [
  ONLY_CHANNEL,
  DM_TARGET,
  SERVER2_TARGET,
];

export interface DiscordMessage {
  id: string;
  author: string;
  uid: string;
  text: string;
  ts: string;
  mine: boolean;
  replyToId?: string;
  replyToAuthor?: string;
  replyToText?: string;
}

export interface StoredMessage {
  id: string;
  author: string;
  text: string;
  mine: boolean;
  ts: number;
}

export interface ChannelMemory {
  messages: StoredMessage[];
  summary: string;
  notes: string[];
  last_replied: string;
  last_seen?: string;
  archived: string[];
  last_compress: number;
  recent: Array<[string, number]>;
}

export interface MemoryStore {
  channels: Record<string, ChannelMemory>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface EngineConfig {
  dryRun: boolean;
  quote: boolean;
  withDm: boolean;
  withServer2: boolean;
  polling: boolean;
  pollSeconds: number;
  me: string;
  myUid: string;
  apiUrl: string;
  model: string;
  temperature: number;
  maxTokens: number;
  persona: string;
  maxHistory: number;
  compressAfter: number;
  keepRecent: number;
  transportMode: 'auto' | 'discord-api' | 'cdp' | 'simulator';
  discordTokenType: 'auto' | 'bot' | 'user';
  discordCdpUrl: string;
}

export interface HandleResult {
  status:
    | 'drafted'
    | 'sent'
    | 'no_messages'
    | 'no_incoming'
    | 'skipped_own'
    | 'already_handled'
    | 'recent_duplicate'
    | 'empty_reply'
    | 'error';
  targetId: string;
  targetLabel: string;
  messageId?: string;
  sentMessageId?: string;
  reply?: string;
  quoted?: boolean;
  mode?: 'tokenharbor' | 'offline-stub';
  transport?: DiscordTransportKind;
  error?: string;
}

export interface VerifyResult {
  label: string;
  channel: string;
  ok: boolean;
  composerLabel: string;
  renderedRows: number;
  unread: 'unread' | 'read' | 'absent';
}

export interface CompressResult {
  compressed: boolean;
  trimmed?: boolean;
  reason?: string;
  archivedCount?: number;
  summary?: string;
  mode?: 'tokenharbor' | 'offline-stub';
}

export type FetchLike = typeof fetch;

export interface EngineOptions {
  memoryFilePath?: string | null;
  apiKey?: string;
  discordToken?: string;
  discordTokenType?: string;
  discordCdpUrl?: string;
  transport?: DiscordTransport | null;
  fetchImpl?: FetchLike;
  now?: () => number;
  seedInitialMessages?: boolean;
}

export function createEmptyChannelMemory(): ChannelMemory {
  return {
    messages: [],
    summary: '',
    notes: [],
    last_replied: '',
    last_seen: '',
    archived: [],
    last_compress: 0,
    recent: [],
  };
}

export function ensureChannelMemory(mem: MemoryStore, cid: string): ChannelMemory {
  if (!mem.channels[cid]) {
    mem.channels[cid] = createEmptyChannelMemory();
  }
  const e = mem.channels[cid];
  e.messages ||= [];
  e.summary ||= '';
  e.notes ||= [];
  e.last_replied ||= '';
  e.archived ||= [];
  e.last_compress ||= 0;
  e.recent ||= [];
  return e;
}

export function sanitizeReply(raw: string): string {
  let reply = (raw || '').trim();
  reply = reply.replace(/^(me|assistant)\s*:\s*/i, '');
  reply = reply.trim().replace(/^["']|["']$/g, '');
  return reply.trim();
}

export function buildPrompt(
  entry: ChannelMemory,
  me: string,
  options: { persona?: string; maxHistory?: number } = {},
): ChatMessage[] {
  const personaTemplate = options.persona?.trim() ? options.persona : PERSONA;
  const personaText = personaTemplate.replace(/\{me\}/g, me || 'me');
  const msgs: ChatMessage[] = [{ role: 'system', content: personaText }];

  const memoryBits: string[] = [];
  if (entry.summary) {
    memoryBits.push('What you remember from before: ' + entry.summary);
  }
  if (entry.notes.length > 0) {
    memoryBits.push('Things you know: ' + entry.notes.join('; '));
  }
  if (memoryBits.length > 0) {
    msgs.push({ role: 'system', content: memoryBits.join(' ') });
  }

  const historyCap = Math.max(1, options.maxHistory ?? MAX_HISTORY);
  const turns = entry.messages.slice(-historyCap);
  const lines = turns.map((t) => {
    const who = t.mine ? 'me' : t.author || 'them';
    return `${who}: ${t.text.slice(0, 300)}`;
  });

  msgs.push({
    role: 'user',
    content:
      'Recent conversation:\n' +
      lines.join('\n') +
      '\n\nWrite only my next reply, replying to the last message.',
  });

  return msgs;
}

export function generateOfflineStubReply(
  entry: ChannelMemory,
  lastText: string,
): string {
  const trimmed = lastText.trim();
  const lower = trimmed.toLowerCase();
  const hasQuestion = trimmed.includes('?');
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;

  const hasEmoji = /[\u{1F300}-\u{1FAFF}]/u.test(trimmed);
  const emojiSuffix = hasEmoji ? ' 😅' : '';

  if (/^(hi|hey|yo|sup|hola|hello)\b/.test(lower) && wordCount <= 3) {
    return `yo whats good${emojiSuffix}`;
  }
  if (/^(lol|lmao|lmfao|haha|bruh|fr|wdym|idk)\b/.test(lower) && wordCount <= 3) {
    return `fr lol`;
  }
  if (/u up\??|you up\??|wyd\??/.test(lower)) {
    return `yea just chilling, u?`;
  }

  const firstNote = entry.notes[0];
  if (hasQuestion) {
    if (lower.includes('who') && firstNote) {
      return `oh yeah ${firstNote.toLowerCase()}, almost forgot lol`;
    }
    if (lower.includes('when') || lower.includes('time') || lower.includes('tonight')) {
      return `prolly later tonight tbh, gotta wrap some stuff up first. ill lyk when im free`;
    }
    if (wordCount > 10) {
      return `honestly idk for sure yet, sounds kinda wild tho. lemme check in a bit and see what everyone else is doing`;
    }
    return `not sure tbh, maybe later?`;
  }

  if (wordCount <= 4) {
    return `bet${emojiSuffix}`;
  }
  if (wordCount <= 14) {
    return `yeah makes sense, ngl i was thinking the same thing`;
  }
  return `damnn thats actually crazy. idk how u even dealt with that lol, lmk how it goes`;
}

export function generateOfflineSummary(
  existingSummary: string,
  oldMessages: StoredMessage[],
): string {
  const speakers = Array.from(
    new Set(oldMessages.map((m) => (m.mine ? 'me' : m.author || 'them'))),
  );
  const sampleFacts = oldMessages
    .slice(-4)
    .map((m) => `${m.mine ? 'me' : m.author || 'them'} mentioned "${m.text.slice(0, 60)}"`);
  const parts = [
    existingSummary ? existingSummary.trim() : '',
    `Talked with ${speakers.join(', ')} (${oldMessages.length} turns). ${sampleFacts.join('; ')}`,
  ].filter(Boolean);
  return parts.join(' ').slice(0, 1200);
}

function createSeedMessages(me: string, myUid: string): Record<string, DiscordMessage[]> {
  const now = Date.now();
  return {
    [GUILD_CHANNEL]: [
      {
        id: '1507432167360434301',
        author: 'zack',
        uid: '991002003001',
        text: 'yo anyone hopping on tonight',
        ts: new Date(now - 120_000).toISOString(),
        mine: false,
      },
      {
        id: '1507432167360434302',
        author: me,
        uid: myUid,
        text: 'maybe in like 20 mins',
        ts: new Date(now - 90_000).toISOString(),
        mine: true,
      },
      {
        id: '1507432167360434303',
        author: 'zack',
        uid: '991002003001',
        text: 'bet, ping me when u load in',
        ts: new Date(now - 45_000).toISOString(),
        mine: false,
      },
    ],
    [DM_CHANNEL]: [
      {
        id: '1529899278321844301',
        author: 'cousin',
        uid: DM_USER,
        text: 'u up?',
        ts: new Date(now - 60_000).toISOString(),
        mine: false,
      },
    ],
    [GUILD2_CHANNEL]: [
      {
        id: '1537857641844441101',
        author: 'kael',
        uid: '882001004002',
        text: 'server update just dropped',
        ts: new Date(now - 180_000).toISOString(),
        mine: false,
      },
    ],
  };
}

export class DcAiEngine {
  private memoryFilePath: string | null;
  private settingsFilePath: string | null;
  private overrideApiKey?: string;
  private overrideDiscordToken?: string;
  private customTransportProvided: boolean;
  private fetchImpl: FetchLike;
  private nowFn: () => number;
  private transport: DiscordTransport | null;
  private identitySynced = false;

  public config: EngineConfig;
  public memory: MemoryStore;
  public channels: Record<string, DiscordMessage[]>;
  public unreadChannels: Set<string>;
  public logs: string[] = [];
  private targets: DiscordTarget[];
  private msgSeq = 1;

  constructor(options: EngineOptions = {}) {
    this.overrideApiKey = options.apiKey;
    this.overrideDiscordToken = options.discordToken;
    this.customTransportProvided = options.transport !== undefined;
    this.fetchImpl = options.fetchImpl || fetch;
    this.nowFn = options.now || (() => Date.now());
    this.targets = ALL_TARGETS.map((t) => ({ ...t }));

    const envTokenType = (
      options.discordTokenType ??
      process.env.DISCORD_TOKEN_TYPE ??
      'auto'
    ).toLowerCase();
    const normalizedTokenType: 'auto' | 'bot' | 'user' =
      envTokenType === 'bot' || envTokenType === 'user' ? envTokenType : 'auto';

    this.config = {
      dryRun: true, // SAFE DEFAULT matching dc-ai.py
      quote: true,
      withDm: false,
      withServer2: false,
      polling: false,
      pollSeconds: POLL_SECONDS,
      me: 'opforever',
      myUid: '100000000000000001',
      apiUrl: API_URL,
      model: DEFAULT_MODEL,
      temperature: 0.9,
      maxTokens: 150,
      persona: PERSONA,
      maxHistory: MAX_HISTORY,
      compressAfter: COMPRESS_AFTER,
      keepRecent: KEEP_RECENT,
      transportMode: 'auto',
      discordTokenType: normalizedTokenType,
      discordCdpUrl: options.discordCdpUrl ?? (process.env.DISCORD_CDP_URL || ''),
    };

    this.settingsFilePath =
      options.memoryFilePath === null
        ? null
        : path.join(process.cwd(), '.data', 'settings.json');
    this.loadSettings();

    if (options.transport !== undefined) {
      this.transport = options.transport;
    } else {
      this.transport = this.buildTransport();
    }

    this.memoryFilePath =
      options.memoryFilePath === undefined
        ? path.join(
            process.cwd(),
            '.data',
            this.transport ? 'memory-live.json' : 'memory-sim.json',
          )
        : options.memoryFilePath;

    this.memory = this.loadMemory();

    if (this.transport || options.seedInitialMessages === false) {
      this.channels = {};
      for (const t of this.targets) {
        this.channels[t.channel] = [];
      }
      this.unreadChannels = new Set<string>();
    } else {
      this.channels = createSeedMessages(this.config.me, this.config.myUid);
      this.unreadChannels = new Set<string>([
        GUILD_CHANNEL,
        DM_CHANNEL,
        GUILD2_CHANNEL,
      ]);
    }

    const modeLabel = this.transport
      ? `real Discord (${this.transport.kind})`
      : 'local Discord simulator (set DISCORD_TOKEN or DISCORD_CDP_URL for live Discord)';
    this.log(`connected as ${this.config.me} via ${modeLabel}`);
  }

  private getDiscordToken(): string {
    if (this.overrideDiscordToken !== undefined) {
      return this.overrideDiscordToken;
    }
    return process.env.DISCORD_TOKEN || process.env.DISCORD_BOT_TOKEN || '';
  }

  private buildTransport(): DiscordTransport | null {
    const mode = this.config.transportMode;
    const token = this.getDiscordToken().trim();
    const cdpUrl = this.config.discordCdpUrl.trim();

    if (mode === 'simulator') {
      return null;
    }
    if (mode === 'discord-api') {
      return token
        ? new DiscordRestTransport({
            token,
            tokenType: this.config.discordTokenType,
            fetchImpl: this.fetchImpl,
          })
        : null;
    }
    if (mode === 'cdp') {
      return cdpUrl ? new DiscordCdpTransport(cdpUrl, this.fetchImpl) : null;
    }

    // auto
    if (token) {
      return new DiscordRestTransport({
        token,
        tokenType: this.config.discordTokenType,
        fetchImpl: this.fetchImpl,
      });
    }
    if (cdpUrl) {
      return new DiscordCdpTransport(cdpUrl, this.fetchImpl);
    }
    return null;
  }

  private loadSettings(): void {
    if (!this.settingsFilePath) return;
    try {
      const raw = fs.readFileSync(this.settingsFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as {
        config?: Partial<EngineConfig>;
        targets?: DiscordTarget[];
      };
      if (parsed.config && typeof parsed.config === 'object') {
        this.applyConfigPatch(parsed.config, false);
      }
      if (Array.isArray(parsed.targets) && parsed.targets.length > 0) {
        this.targets = parsed.targets;
      }
    } catch {
      // No saved settings yet
    }
  }

  private saveSettings(): void {
    if (!this.settingsFilePath) return;
    try {
      const dir = path.dirname(this.settingsFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.settingsFilePath}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ config: this.config, targets: this.targets }, null, 2),
        'utf-8',
      );
      fs.renameSync(tmp, this.settingsFilePath);
    } catch {
      // ignore
    }
  }

  public applyConfigPatch(
    patch: Partial<EngineConfig>,
    persist = true,
  ): EngineConfig {
    const prevMode = this.config.transportMode;
    const prevTokenType = this.config.discordTokenType;
    const prevCdp = this.config.discordCdpUrl;

    if (typeof patch.dryRun === 'boolean') this.config.dryRun = patch.dryRun;
    if (typeof patch.quote === 'boolean') this.config.quote = patch.quote;
    if (typeof patch.withDm === 'boolean') this.config.withDm = patch.withDm;
    if (typeof patch.withServer2 === 'boolean') {
      this.config.withServer2 = patch.withServer2;
    }
    if (typeof patch.polling === 'boolean') this.config.polling = patch.polling;
    if (typeof patch.pollSeconds === 'number' && Number.isFinite(patch.pollSeconds)) {
      this.config.pollSeconds = Math.max(1, Math.min(300, Math.round(patch.pollSeconds)));
    }
    if (typeof patch.me === 'string' && patch.me.trim()) {
      this.config.me = patch.me.trim().slice(0, 32);
    }
    if (typeof patch.apiUrl === 'string' && patch.apiUrl.trim()) {
      this.config.apiUrl = normalizeChatCompletionsUrl(patch.apiUrl);
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      this.config.model = patch.model.trim().slice(0, 120);
    }
    if (typeof patch.temperature === 'number' && Number.isFinite(patch.temperature)) {
      this.config.temperature = Math.max(0, Math.min(2, Number(patch.temperature.toFixed(2))));
    }
    if (typeof patch.maxTokens === 'number' && Number.isFinite(patch.maxTokens)) {
      this.config.maxTokens = Math.max(16, Math.min(2000, Math.round(patch.maxTokens)));
    }
    if (typeof patch.persona === 'string' && patch.persona.trim()) {
      this.config.persona = patch.persona;
    }
    if (typeof patch.maxHistory === 'number' && Number.isFinite(patch.maxHistory)) {
      this.config.maxHistory = Math.max(1, Math.min(50, Math.round(patch.maxHistory)));
    }
    if (typeof patch.compressAfter === 'number' && Number.isFinite(patch.compressAfter)) {
      this.config.compressAfter = Math.max(10, Math.min(500, Math.round(patch.compressAfter)));
    }
    if (typeof patch.keepRecent === 'number' && Number.isFinite(patch.keepRecent)) {
      this.config.keepRecent = Math.max(5, Math.min(100, Math.round(patch.keepRecent)));
    }
    if (
      patch.transportMode === 'auto' ||
      patch.transportMode === 'discord-api' ||
      patch.transportMode === 'cdp' ||
      patch.transportMode === 'simulator'
    ) {
      this.config.transportMode = patch.transportMode;
    }
    if (
      patch.discordTokenType === 'auto' ||
      patch.discordTokenType === 'bot' ||
      patch.discordTokenType === 'user'
    ) {
      this.config.discordTokenType = patch.discordTokenType;
    }
    if (typeof patch.discordCdpUrl === 'string') {
      this.config.discordCdpUrl = patch.discordCdpUrl.trim();
    }

    if (
      !this.customTransportProvided &&
      (prevMode !== this.config.transportMode ||
        prevTokenType !== this.config.discordTokenType ||
        prevCdp !== this.config.discordCdpUrl)
    ) {
      this.transport = this.buildTransport();
      this.identitySynced = false;
      this.log(`transport switched to ${this.getTransportKind()}`);
    }

    if (persist) {
      this.saveSettings();
    }
    return this.config;
  }

  public resetSettings(): void {
    this.config.apiUrl = API_URL;
    this.config.model = DEFAULT_MODEL;
    this.config.temperature = 0.9;
    this.config.maxTokens = 150;
    this.config.persona = PERSONA;
    this.config.maxHistory = MAX_HISTORY;
    this.config.compressAfter = COMPRESS_AFTER;
    this.config.keepRecent = KEEP_RECENT;
    this.config.pollSeconds = POLL_SECONDS;
    this.config.transportMode = 'auto';
    if (!this.customTransportProvided) {
      this.transport = this.buildTransport();
      this.identitySynced = false;
    }
    this.saveSettings();
    this.log('settings reset to defaults');
  }

  public upsertTarget(input: {
    originalChannel?: string;
    label: string;
    displayName: string;
    channel: string;
    guild?: string;
    user?: string;
    enabled?: boolean;
  }): DiscordTarget {
    const channel = input.channel.trim();
    if (!channel) {
      throw new Error('Channel ID is required');
    }
    const guild = (input.guild || '').trim();
    const user = (input.user || '').trim();
    const label = input.label.trim() || channel;
    const isDm = label === 'dm' || Boolean(user && !guild);
    const targetPath = isDm ? `@me/${channel}` : `${guild || '0'}/${channel}`;

    const matchIdx = this.targets.findIndex(
      (t) =>
        (input.originalChannel && t.channel === input.originalChannel) ||
        t.channel === channel ||
        (t.isBuiltin && t.label === label),
    );

    const nextTarget: DiscordTarget = {
      label,
      displayName: input.displayName.trim() || label,
      channel,
      path: targetPath,
      user,
      guild,
      isBuiltin: matchIdx >= 0 ? this.targets[matchIdx].isBuiltin : false,
      enabled: input.enabled ?? true,
    };

    if (matchIdx >= 0) {
      this.targets[matchIdx] = nextTarget;
    } else {
      this.targets.push(nextTarget);
    }

    this.channels[channel] ||= [];
    this.saveSettings();
    this.log(`target saved: ${nextTarget.displayName} (${nextTarget.channel})`);
    return nextTarget;
  }

  public removeTarget(channelId: string): boolean {
    const target = this.targets.find((t) => t.channel === channelId);
    if (!target || target.isBuiltin) {
      return false;
    }
    this.targets = this.targets.filter((t) => t.channel !== channelId);
    this.saveSettings();
    this.log(`removed custom target ${channelId}`);
    return true;
  }

  public async resolveDmForUser(userId: string): Promise<string | null> {
    if (!this.transport?.resolveDmChannel) {
      throw new Error('DM resolution requires an active Discord API connection');
    }
    await this.ensureIdentity();
    const dmCid = await this.transport.resolveDmChannel(userId.trim());
    if (dmCid) {
      const dmTarget = this.targets.find((t) => t.label === 'dm');
      if (dmTarget) {
        dmTarget.user = userId.trim();
        dmTarget.channel = dmCid;
        dmTarget.path = `@me/${dmCid}`;
        dmTarget.displayName = `DM (${userId.trim()})`;
        this.channels[dmCid] ||= [];
        this.saveSettings();
        this.log(`resolved DM channel for user ${userId.trim()}: ${dmCid}`);
      }
    }
    return dmCid;
  }

  public getTransportKind(): DiscordTransportKind {
    return this.transport ? this.transport.kind : 'simulator';
  }

  public getApiKey(): string {
    if (this.overrideApiKey !== undefined) {
      return this.overrideApiKey;
    }
    return (
      process.env.TOKENHARBOR_API_KEY ||
      process.env.HERMES_CUSTOM_TOKENHARBOR_AI_API_KEY ||
      ''
    );
  }

  public log(msg: string): string {
    const d = new Date(this.nowFn());
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const line = `[${hh}:${mm}:${ss}] ${msg}`;
    this.logs.push(line);
    if (this.logs.length > 200) {
      this.logs = this.logs.slice(-200);
    }
    return line;
  }

  public loadMemory(): MemoryStore {
    if (!this.memoryFilePath) {
      return { channels: {} };
    }
    try {
      const raw = fs.readFileSync(this.memoryFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<MemoryStore>;
      if (parsed && typeof parsed === 'object' && parsed.channels) {
        for (const cid of Object.keys(parsed.channels)) {
          ensureChannelMemory(parsed as MemoryStore, cid);
        }
        return parsed as MemoryStore;
      }
    } catch {
      // Fresh memory store when file does not exist or is unreadable
    }
    return { channels: {} };
  }

  public saveMemory(): void {
    if (!this.memoryFilePath) {
      return;
    }
    try {
      const dir = path.dirname(this.memoryFilePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.memoryFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.memory, null, 1), 'utf-8');
      fs.renameSync(tmp, this.memoryFilePath);
    } catch {
      // Non-fatal in ephemeral / read-only environments
    }
  }

  public getActiveTargets(): DiscordTarget[] {
    return this.targets.filter((t) => {
      if (t.label === 'robloxistan') return true;
      if (t.label === 'dm') return this.config.withDm;
      if (t.label === 'server2') return this.config.withServer2;
      return t.enabled !== false;
    });
  }

  public getTargetByChannel(channelId: string): DiscordTarget | undefined {
    return this.targets.find((t) => t.channel === channelId);
  }

  public async ensureIdentity(): Promise<void> {
    if (!this.transport || this.identitySynced) return;
    try {
      const id = await this.transport.fetchIdentity();
      if (id) {
        this.config.me = id.me;
        this.config.myUid = id.myUid;
        this.identitySynced = true;
        this.log(`authenticated Discord identity: ${id.me} (${id.myUid})`);

        const dmTarget = this.targets[1];
        if (
          !process.env.DISCORD_DM_CHANNEL_ID &&
          dmTarget?.user &&
          this.transport.resolveDmChannel
        ) {
          const dmCid = await this.transport.resolveDmChannel(dmTarget.user);
          if (dmCid && dmCid !== dmTarget.channel) {
            dmTarget.channel = dmCid;
            dmTarget.path = `@me/${dmCid}`;
            this.channels[dmCid] ||= [];
            this.log(`resolved DM channel for user ${dmTarget.user}: ${dmCid}`);
          }
        }
      }
    } catch (err) {
      this.log(
        `Discord identity fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  public async syncChannel(channelId: string): Promise<DiscordMessage[]> {
    const target = this.getTargetByChannel(channelId);
    if (!target || !this.transport) {
      return this.channels[channelId] || [];
    }
    await this.ensureIdentity();
    const msgs = await this.transport.readMessages(target, {
      me: this.config.me,
      myUid: this.config.myUid,
    });
    this.channels[channelId] = msgs;
    const added = this.memIngest(channelId, msgs);
    if (added > 0) {
      this.saveMemory();
    }
    const entry = ensureChannelMemory(this.memory, channelId);
    const nonEmpty = msgs.filter((m) => m.text.trim().length > 0);
    const lastNonEmpty = nonEmpty[nonEmpty.length - 1];
    if (
      lastNonEmpty &&
      !lastNonEmpty.mine &&
      lastNonEmpty.author !== this.config.me &&
      entry.last_replied !== lastNonEmpty.id &&
      entry.last_seen !== lastNonEmpty.id
    ) {
      this.unreadChannels.add(channelId);
    } else {
      this.unreadChannels.delete(channelId);
    }
    return msgs;
  }

  public async unreadStateAsync(
    target: DiscordTarget,
  ): Promise<'unread' | 'read' | 'absent'> {
    if (this.transport) {
      const state = await this.transport.unreadState(target);
      if (state === 'unread') {
        this.unreadChannels.add(target.channel);
      } else {
        this.unreadChannels.delete(target.channel);
      }
      return state;
    }
    if (!this.channels[target.channel]) return 'absent';
    return this.unreadChannels.has(target.channel) ? 'unread' : 'read';
  }

  public unreadState(target: DiscordTarget): 'unread' | 'read' | 'absent' {
    if (!this.channels[target.channel]) return 'absent';
    return this.unreadChannels.has(target.channel) ? 'unread' : 'read';
  }

  public memIngest(cid: string, msgs: DiscordMessage[]): number {
    const entry = ensureChannelMemory(this.memory, cid);
    const seen = new Set(entry.messages.map((m) => m.id));
    const archived = new Set(entry.archived);
    let added = 0;

    for (const m of msgs) {
      if (!m.id || seen.has(m.id) || archived.has(m.id) || !m.text) {
        continue;
      }
      entry.messages.push({
        id: m.id,
        author: m.author || '',
        text: m.text.slice(0, 1500),
        mine: Boolean(m.mine),
        ts: Math.floor(this.nowFn() / 1000),
      });
      seen.add(m.id);
      added += 1;
    }
    return added;
  }

  public async callLlm(
    messages: ChatMessage[],
    options: {
      maxTokens?: number;
      temperature?: number;
      fallbackContext?: { entry: ChannelMemory; lastText: string };
    } = {},
  ): Promise<{ text: string; mode: 'tokenharbor' | 'offline-stub' }> {
    const key = this.getApiKey();
    const maxTokens = options.maxTokens ?? this.config.maxTokens;
    const temperature = options.temperature ?? this.config.temperature;

    if (!key) {
      const text = options.fallbackContext
        ? generateOfflineStubReply(
            options.fallbackContext.entry,
            options.fallbackContext.lastText,
          )
        : 'offline summary';
      return { text, mode: 'offline-stub' };
    }

    const resp = await this.fetchImpl(this.config.apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.config.model,
        messages,
        max_tokens: maxTokens,
        temperature,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`API ${resp.status}: ${errText.slice(0, 160)}`);
    }

    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = (data.choices?.[0]?.message?.content || '').trim();
    return { text: content, mode: 'tokenharbor' };
  }

  public async maybeCompress(
    cid: string,
    force = false,
  ): Promise<CompressResult> {
    const entry = ensureChannelMemory(this.memory, cid);
    const nowSec = Math.floor(this.nowFn() / 1000);
    const keepRecent = this.config.keepRecent;
    const compressAfter = this.config.compressAfter;

    if (!force) {
      if (entry.messages.length > 600) {
        const dropped = entry.messages.slice(0, -keepRecent).map((m) => m.id);
        entry.archived = [...entry.archived, ...dropped].slice(-ARCHIVED_CAP);
        entry.messages = entry.messages.slice(-keepRecent);
        this.saveMemory();
        this.log(`[${cid}] hard-trimmed runaway history to ${keepRecent} turns`);
        return { compressed: true, trimmed: true, archivedCount: dropped.length };
      }
      if (entry.messages.length <= compressAfter) {
        return { compressed: false, reason: 'below_threshold' };
      }
      if (nowSec - entry.last_compress < 90) {
        return { compressed: false, reason: 'cooldown' };
      }
    }

    const old = entry.messages.slice(0, -keepRecent);
    if (old.length === 0) {
      return { compressed: false, reason: 'nothing_to_compress' };
    }

    const transcript = old
      .map((m) => `${m.mine ? 'me' : m.author || 'them'}: ${m.text}`)
      .join('\n');

    const prompt: ChatMessage[] = [
      {
        role: 'system',
        content:
          'Compress this Discord conversation into durable memory for a chat bot. ' +
          'Keep: names, relationships, facts, plans, running jokes, tone. ' +
          'Drop: small talk filler. Max 120 words, plain text, no lists.',
      },
      {
        role: 'user',
        content: `${entry.summary || ''}\n${transcript}`,
      },
    ];

    const key = this.getApiKey();
    let summary = '';
    let mode: 'tokenharbor' | 'offline-stub' = 'offline-stub';

    if (key) {
      const result = await this.callLlm(prompt, {
        maxTokens: 220,
        temperature: 0.3,
      });
      summary = result.text;
      mode = result.mode;
    } else {
      summary = generateOfflineSummary(entry.summary, old);
      mode = 'offline-stub';
    }

    entry.summary = summary.slice(0, 1200);
    entry.archived = [...entry.archived, ...old.map((m) => m.id)].slice(
      -ARCHIVED_CAP,
    );
    entry.messages = entry.messages.slice(-keepRecent);
    entry.last_compress = nowSec;
    this.saveMemory();
    this.log(`[${cid}] compressed ${old.length} turns into the summary (${mode})`);

    return {
      compressed: true,
      archivedCount: old.length,
      summary: entry.summary,
      mode,
    };
  }

  public addNote(note: string, channelTarget: string = 'active'): string[] {
    const clean = note.trim();
    if (!clean) return [];

    let channelIds: string[] = [];
    if (channelTarget === 'all') {
      channelIds = this.targets.map((t) => t.channel);
    } else if (channelTarget === 'active') {
      channelIds = this.getActiveTargets().map((t) => t.channel);
    } else {
      channelIds = [channelTarget];
    }

    for (const cid of channelIds) {
      const entry = ensureChannelMemory(this.memory, cid);
      if (!entry.notes.includes(clean)) {
        entry.notes.push(clean);
      }
    }
    this.saveMemory();
    this.log(`note added to [${channelIds.join(', ')}]: ${clean}`);
    return channelIds;
  }

  public forgetMemory(target: string = 'all'): string[] {
    if (target === 'all') {
      const cleared = Object.keys(this.memory.channels);
      this.memory = { channels: {} };
      if (this.memoryFilePath && fs.existsSync(this.memoryFilePath)) {
        try {
          fs.unlinkSync(this.memoryFilePath);
        } catch {
          // ignore
        }
      }
      this.log('memory wiped entirely');
      return cleared;
    }

    delete this.memory.channels[target];
    this.saveMemory();
    this.log(`memory cleared for ${target}`);
    return [target];
  }

  public injectMessage(
    channelId: string,
    author: string,
    text: string,
    mine = false,
  ): DiscordMessage {
    if (this.transport) {
      throw new Error(
        `Cannot simulate synthetic messages while connected via ${this.transport.kind}`,
      );
    }
    const cleanText = text.trim();
    if (!cleanText) {
      throw new Error('Message text cannot be empty');
    }
    if (!this.channels[channelId]) {
      this.channels[channelId] = [];
    }
    const id = `${this.nowFn()}${String(this.msgSeq++).padStart(4, '0')}`;
    const msg: DiscordMessage = {
      id,
      author: mine ? this.config.me : author.trim() || 'someone',
      uid: mine ? this.config.myUid : '999000111222',
      text: cleanText,
      ts: new Date(this.nowFn()).toISOString(),
      mine,
    };
    this.channels[channelId].push(msg);
    if (!mine) {
      this.unreadChannels.add(channelId);
    }
    this.log(
      `[${channelId}] injected ${mine ? 'outgoing' : 'incoming'} message from ${msg.author}: ${JSON.stringify(cleanText.slice(0, 70))}`,
    );
    return msg;
  }

  public async verifyTargets(): Promise<VerifyResult[]> {
    const results: VerifyResult[] = [];
    if (this.transport) {
      await this.ensureIdentity();
    }
    for (const t of this.getActiveTargets()) {
      if (this.transport) {
        const res = await this.transport.verifyTarget(t, {
          me: this.config.me,
          myUid: this.config.myUid,
        });
        if (res.unread === 'unread') {
          this.unreadChannels.add(t.channel);
        } else {
          this.unreadChannels.delete(t.channel);
        }
        this.log(
          `verify ${t.label} (${t.channel}): ${res.ok ? 'OK' : 'FAIL'} (${res.composerLabel}, ${res.renderedRows} messages rendered)`,
        );
        results.push(res);
      } else {
        const msgs = this.channels[t.channel];
        const ok = Array.isArray(msgs);
        const label = ok ? `Message ${t.displayName}` : 'no composer';
        const rows = ok ? msgs.length : 0;
        const unread = this.unreadState(t);
        this.log(
          `verify ${t.label} (${t.channel}): ${ok ? 'OK' : 'FAIL'} (${label}, ${rows} messages rendered)`,
        );
        results.push({
          label: t.label,
          channel: t.channel,
          ok,
          composerLabel: label,
          renderedRows: rows,
          unread,
        });
      }
    }
    return results;
  }

  public async sayTest(
    text: string,
    author = 'someone',
  ): Promise<{
    reply: string;
    mode: 'tokenharbor' | 'offline-stub';
    prompt: ChatMessage[];
  }> {
    const clean = text.trim();
    if (!clean) {
      throw new Error('Text cannot be empty');
    }
    const tempEntry: ChannelMemory = {
      messages: [
        {
          id: 'say-test',
          author,
          text: clean,
          mine: false,
          ts: Math.floor(this.nowFn() / 1000),
        },
      ],
      summary: '',
      notes: [],
      last_replied: '',
      archived: [],
      last_compress: 0,
      recent: [],
    };
    const prompt = buildPrompt(tempEntry, this.config.me, {
      persona: this.config.persona,
      maxHistory: this.config.maxHistory,
    });
    const raw = await this.callLlm(prompt, {
      fallbackContext: { entry: tempEntry, lastText: clean },
    });
    const reply = sanitizeReply(raw.text);
    this.log(
      `[--say] ${JSON.stringify(clean)} -> ${JSON.stringify(reply)} (${raw.mode})`,
    );
    return { reply, mode: raw.mode, prompt };
  }

  public async handleTarget(
    target: DiscordTarget,
    options: { dryRun?: boolean; force?: boolean; quote?: boolean } = {},
  ): Promise<HandleResult> {
    const dryRun = options.dryRun ?? this.config.dryRun;
    const force = options.force ?? false;
    const quote = options.quote ?? this.config.quote;
    const cid = target.channel;
    const transportKind = this.getTransportKind();

    let rawMsgs: DiscordMessage[] = [];
    if (this.transport) {
      try {
        rawMsgs = await this.syncChannel(cid);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`[${target.label}] Discord sync failed: ${msg}`);
        return {
          status: 'error',
          targetId: cid,
          targetLabel: target.label,
          transport: transportKind,
          error: msg,
        };
      }
    } else {
      rawMsgs = this.channels[cid] || [];
    }

    if (rawMsgs.length === 0) {
      this.log(`[${target.label}] no messages rendered, skipping`);
      return {
        status: 'no_messages',
        targetId: cid,
        targetLabel: target.label,
        transport: transportKind,
      };
    }

    const latestRawId = rawMsgs[rawMsgs.length - 1].id;
    const newCount = this.memIngest(cid, rawMsgs);
    if (newCount > 0) {
      this.saveMemory();
    }

    const entry = ensureChannelMemory(this.memory, cid);
    const msgs = rawMsgs.filter((m) => m.text.trim().length > 0);
    if (msgs.length === 0) {
      this.transport?.markChecked?.(cid, latestRawId);
      this.unreadChannels.delete(cid);
      return {
        status: 'no_messages',
        targetId: cid,
        targetLabel: target.label,
        transport: transportKind,
      };
    }

    let last = msgs[msgs.length - 1];
    if (force) {
      const incoming = msgs.filter(
        (m) => !m.mine && m.author !== this.config.me && m.text.trim().length > 0,
      );
      if (incoming.length === 0) {
        this.transport?.markChecked?.(cid, latestRawId);
        this.unreadChannels.delete(cid);
        this.log(`[${target.label}] no incoming message to answer`);
        return {
          status: 'no_incoming',
          targetId: cid,
          targetLabel: target.label,
          transport: transportKind,
        };
      }
      last = incoming[incoming.length - 1];
    } else if (last.mine || last.author === this.config.me) {
      this.transport?.markChecked?.(cid, latestRawId);
      this.unreadChannels.delete(cid);
      return {
        status: 'skipped_own',
        targetId: cid,
        targetLabel: target.label,
        transport: transportKind,
      };
    }

    if (
      !force &&
      (entry.last_replied === last.id || entry.last_seen === last.id)
    ) {
      this.transport?.markChecked?.(cid, latestRawId);
      this.unreadChannels.delete(cid);
      return {
        status: 'already_handled',
        targetId: cid,
        targetLabel: target.label,
        messageId: last.id,
        transport: transportKind,
      };
    }

    const nowSec = Math.floor(this.nowFn() / 1000);
    const digest = `${last.author}|${last.text.slice(0, 80)}`;
    entry.recent = (entry.recent || []).filter((r) => nowSec - r[1] < 120);
    if (!force && entry.recent.some((r) => r[0] === digest)) {
      this.transport?.markChecked?.(cid, latestRawId);
      this.unreadChannels.delete(cid);
      return {
        status: 'recent_duplicate',
        targetId: cid,
        targetLabel: target.label,
        messageId: last.id,
        transport: transportKind,
      };
    }

    this.log(`[${target.label}] <- ${JSON.stringify(last.text.slice(0, 70))}`);
    const prompt = buildPrompt(entry, this.config.me, {
      persona: this.config.persona,
      maxHistory: this.config.maxHistory,
    });

    let reply = '';
    let mode: 'tokenharbor' | 'offline-stub' = 'offline-stub';
    try {
      const llm = await this.callLlm(prompt, {
        fallbackContext: { entry, lastText: last.text },
      });
      reply = sanitizeReply(llm.text);
      mode = llm.mode;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`AI failed: ${msg}`);
      return {
        status: 'error',
        targetId: cid,
        targetLabel: target.label,
        messageId: last.id,
        transport: transportKind,
        error: msg,
      };
    }

    if (!reply) {
      return {
        status: 'empty_reply',
        targetId: cid,
        targetLabel: target.label,
        messageId: last.id,
        transport: transportKind,
      };
    }

    if (dryRun) {
      entry.last_seen = last.id;
      this.transport?.markChecked?.(cid, latestRawId);
      this.unreadChannels.delete(cid);
      this.saveMemory();
      this.log(
        `[${target.label}] draft: ${JSON.stringify(reply)} (dry-run, not sent, ${mode})`,
      );
      return {
        status: 'drafted',
        targetId: cid,
        targetLabel: target.label,
        messageId: last.id,
        reply,
        quoted: false,
        mode,
        transport: transportKind,
      };
    }

    if (!quote) {
      this.log(`[${target.label}] --no-quote: sending plain`);
    }

    let sentMessageId = `${this.nowFn()}${String(this.msgSeq++).padStart(4, '0')}`;
    let actuallyQuoted = quote;

    if (this.transport) {
      try {
        const posted = await this.transport.sendMessage(
          target,
          reply,
          quote ? last.id : undefined,
        );
        sentMessageId = posted.id;
        actuallyQuoted = posted.quoted;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`[${target.label}] Discord send failed: ${msg}`);
        return {
          status: 'error',
          targetId: cid,
          targetLabel: target.label,
          messageId: last.id,
          transport: transportKind,
          error: msg,
        };
      }
    }

    const outgoing: DiscordMessage = {
      id: sentMessageId,
      author: this.config.me,
      uid: this.config.myUid,
      text: reply,
      ts: new Date(this.nowFn()).toISOString(),
      mine: true,
      ...(actuallyQuoted
        ? {
            replyToId: last.id,
            replyToAuthor: last.author,
            replyToText: last.text.slice(0, 80),
          }
        : {}),
    };

    this.channels[cid].push(outgoing);
    this.memIngest(cid, [outgoing]);
    entry.last_replied = last.id;
    entry.last_seen = last.id;
    const nextPair: [string, number] = [digest, nowSec];
    entry.recent = [...entry.recent, nextPair].slice(-20);
    this.transport?.markChecked?.(cid, sentMessageId);
    this.unreadChannels.delete(cid);
    this.saveMemory();

    this.log(
      `[${target.label}] sent${actuallyQuoted ? ' (quoted)' : ''} via ${transportKind}: ${JSON.stringify(reply)} (${mode})`,
    );

    return {
      status: 'sent',
      targetId: cid,
      targetLabel: target.label,
      messageId: last.id,
      sentMessageId,
      reply,
      quoted: actuallyQuoted,
      mode,
      transport: transportKind,
    };
  }

  public async pollTick(): Promise<HandleResult[]> {
    const results: HandleResult[] = [];
    for (const target of this.getActiveTargets()) {
      const state = await this.unreadStateAsync(target);
      if (state === 'read') {
        continue;
      }
      const res = await this.handleTarget(target);
      await this.maybeCompress(target.channel, false);
      results.push(res);
    }
    return results;
  }

  public getSnapshot() {
    const activeSet = new Set(this.getActiveTargets().map((t) => t.channel));
    const transport = this.getTransportKind();
    return {
      config: { ...this.config },
      apiConfigured: Boolean(this.getApiKey()),
      transport,
      discordConnected: transport !== 'simulator',
      model: this.config.model,
      apiUrl: this.config.apiUrl,
      targets: this.targets.map((t) => ({
        ...t,
        active: activeSet.has(t.channel),
        unread: this.unreadState(t),
        messages: this.channels[t.channel] || [],
        memory: ensureChannelMemory(this.memory, t.channel),
      })),
      logs: [...this.logs],
    };
  }
}
