import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  CornerUpLeft,
  Database,
  Hash,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';

interface DiscordMessage {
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

interface StoredMessage {
  id: string;
  author: string;
  text: string;
  mine: boolean;
  ts: number;
}

interface ChannelMemory {
  messages: StoredMessage[];
  summary: string;
  notes: string[];
  last_replied: string;
  last_seen?: string;
  archived: string[];
  last_compress: number;
}

interface TargetSnapshot {
  label: string;
  displayName: string;
  channel: string;
  path: string;
  user: string;
  guild: string;
  isBuiltin?: boolean;
  enabled?: boolean;
  active: boolean;
  unread: 'unread' | 'read' | 'absent';
  messages: DiscordMessage[];
  memory: ChannelMemory;
}

interface EngineConfig {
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

interface EngineSnapshot {
  config: EngineConfig;
  apiConfigured: boolean;
  transport: 'discord-api' | 'cdp' | 'simulator';
  discordConnected: boolean;
  model: string;
  apiUrl: string;
  targets: TargetSnapshot[];
  logs: string[];
}

interface VerifyResult {
  label: string;
  channel: string;
  ok: boolean;
  composerLabel: string;
  renderedRows: number;
  unread: string;
}

interface HandleResult {
  status: string;
  targetId: string;
  targetLabel: string;
  reply?: string;
  quoted?: boolean;
  mode?: string;
  error?: string;
}

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : '{}',
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

const API_PRESETS = [
  {
    label: 'TokenHarbor',
    url: 'https://tokenharbor.ai/v1/chat/completions',
    model: 'deepseek-v4.1-flash:free',
  },
  {
    label: 'OpenAI',
    url: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4o-mini',
  },
  {
    label: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'deepseek/deepseek-chat',
  },
  {
    label: 'Groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'llama-3.3-70b-versatile',
  },
  {
    label: 'Local Ollama',
    url: 'http://127.0.0.1:11434/v1/chat/completions',
    model: 'llama3.2',
  },
];

export default function App() {
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [selectedChannel, setSelectedChannel] = useState<string>('');
  const [rightTab, setRightTab] = useState<'memory' | 'say' | 'logs'>('memory');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Settings Modal state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'ai' | 'discord' | 'behavior'>('ai');
  const [draftConfig, setDraftConfig] = useState<EngineConfig | null>(null);
  const [targetEdits, setTargetEdits] = useState<
    Record<string, { displayName: string; channel: string; guild: string; user: string }>
  >({});
  const [newTarget, setNewTarget] = useState({
    label: '',
    displayName: '',
    channel: '',
    guild: '',
    user: '',
  });
  const [settingsSavedMsg, setSettingsSavedMsg] = useState<string | null>(null);

  // Incoming message simulator
  const [simAuthor, setSimAuthor] = useState('zack');
  const [simText, setSimText] = useState('');
  const [simMine, setSimMine] = useState(false);

  // Quick --say tester
  const [sayText, setSayText] = useState('yo u free tonight?');
  const [sayResult, setSayResult] = useState<{
    reply: string;
    mode: string;
  } | null>(null);

  // Memory note input
  const [noteInput, setNoteInput] = useState('');
  const [noteScope, setNoteScope] = useState<'selected' | 'all'>('selected');

  // Last draft / action banner
  const [lastAction, setLastAction] = useState<HandleResult | null>(null);
  const [verifyResults, setVerifyResults] = useState<VerifyResult[] | null>(null);

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch('/api/state');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as EngineSnapshot;
      setSnapshot(data);
      setSelectedChannel((prev) =>
        data.targets.some((t) => t.channel === prev)
          ? prev
          : data.targets[0]?.channel || '',
      );
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load state');
    }
  }, []);

  useEffect(() => {
    fetchState();
  }, [fetchState]);

  useEffect(() => {
    if (!snapshot?.config.polling) return;
    const intervalMs = Math.max(1000, (snapshot.config.pollSeconds || 2) * 1000);
    const id = setInterval(fetchState, intervalMs);
    return () => clearInterval(id);
  }, [snapshot?.config.polling, snapshot?.config.pollSeconds, fetchState]);

  const openSettings = () => {
    if (!snapshot) return;
    setDraftConfig({ ...snapshot.config });
    const edits: Record<
      string,
      { displayName: string; channel: string; guild: string; user: string }
    > = {};
    for (const t of snapshot.targets) {
      edits[t.channel] = {
        displayName: t.displayName,
        channel: t.channel,
        guild: t.guild,
        user: t.user,
      };
    }
    setTargetEdits(edits);
    setSettingsSavedMsg(null);
    setSettingsOpen(true);
  };

  const currentTarget = useMemo(() => {
    if (!snapshot) return null;
    return (
      snapshot.targets.find((t) => t.channel === selectedChannel) ||
      snapshot.targets[0] ||
      null
    );
  }, [snapshot, selectedChannel]);

  const updateConfig = async (patch: Record<string, unknown>) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = await postJson<EngineSnapshot>('/api/config', patch);
      setSnapshot(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Config update failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAllSettings = async () => {
    if (!draftConfig) return;
    setBusy(true);
    setErrorMsg(null);
    setSettingsSavedMsg(null);
    try {
      const next = await postJson<EngineSnapshot>('/api/config', draftConfig);
      setSnapshot(next);
      setDraftConfig({ ...next.config });
      setSettingsSavedMsg('Settings saved');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setBusy(false);
    }
  };

  const handleResetSettings = async () => {
    setBusy(true);
    setErrorMsg(null);
    setSettingsSavedMsg(null);
    try {
      const next = await postJson<EngineSnapshot>('/api/reset-settings');
      setSnapshot(next);
      setDraftConfig({ ...next.config });
      setSettingsSavedMsg('Reset to default settings');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Reset failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTarget = async (origChannel: string, label: string) => {
    const edit = targetEdits[origChannel];
    if (!edit || !edit.channel.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setSettingsSavedMsg(null);
    try {
      const data = await postJson<{ state: EngineSnapshot }>('/api/targets', {
        action: 'upsert',
        originalChannel: origChannel,
        label,
        displayName: edit.displayName,
        channel: edit.channel,
        guild: edit.guild,
        user: edit.user,
      });
      setSnapshot(data.state);
      const refreshed: Record<
        string,
        { displayName: string; channel: string; guild: string; user: string }
      > = {};
      for (const t of data.state.targets) {
        refreshed[t.channel] = {
          displayName: t.displayName,
          channel: t.channel,
          guild: t.guild,
          user: t.user,
        };
      }
      setTargetEdits(refreshed);
      if (selectedChannel === origChannel) {
        setSelectedChannel(edit.channel.trim());
      }
      setSettingsSavedMsg(`Saved target ${edit.displayName}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Target update failed');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveDm = async (userId: string) => {
    if (!userId.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setSettingsSavedMsg(null);
    try {
      const data = await postJson<{ channelId: string; state: EngineSnapshot }>(
        '/api/resolve-dm',
        { userId },
      );
      setSnapshot(data.state);
      const refreshed: Record<
        string,
        { displayName: string; channel: string; guild: string; user: string }
      > = {};
      for (const t of data.state.targets) {
        refreshed[t.channel] = {
          displayName: t.displayName,
          channel: t.channel,
          guild: t.guild,
          user: t.user,
        };
      }
      setTargetEdits(refreshed);
      setSettingsSavedMsg(`Resolved DM channel: ${data.channelId}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'DM resolution failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAddCustomTarget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTarget.channel.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setSettingsSavedMsg(null);
    try {
      const data = await postJson<{ state: EngineSnapshot }>('/api/targets', {
        action: 'upsert',
        label: newTarget.label || newTarget.channel,
        displayName: newTarget.displayName || newTarget.label || newTarget.channel,
        channel: newTarget.channel,
        guild: newTarget.guild,
        user: newTarget.user,
        enabled: true,
      });
      setSnapshot(data.state);
      const refreshed: Record<
        string,
        { displayName: string; channel: string; guild: string; user: string }
      > = {};
      for (const t of data.state.targets) {
        refreshed[t.channel] = {
          displayName: t.displayName,
          channel: t.channel,
          guild: t.guild,
          user: t.user,
        };
      }
      setTargetEdits(refreshed);
      setNewTarget({ label: '', displayName: '', channel: '', guild: '', user: '' });
      setSettingsSavedMsg('Custom target added');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to add target');
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveTarget = async (channel: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{ state: EngineSnapshot }>('/api/targets', {
        action: 'remove',
        channel,
      });
      setSnapshot(data.state);
      setSettingsSavedMsg('Custom target removed');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove target');
    } finally {
      setBusy(false);
    }
  };

  const handleInjectMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentTarget || !simText.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{ state: EngineSnapshot }>('/api/messages', {
        channelId: currentTarget.channel,
        author: simAuthor,
        text: simText,
        mine: simMine,
      });
      setSnapshot(data.state);
      setSimText('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send message');
    } finally {
      setBusy(false);
    }
  };

  const handleReplyNow = async () => {
    if (!currentTarget) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{
        result: HandleResult;
        state: EngineSnapshot;
      }>('/api/reply-now', {
        channelId: currentTarget.channel,
      });
      setSnapshot(data.state);
      setLastAction(data.result);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Reply failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePollTick = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{
        results: HandleResult[];
        state: EngineSnapshot;
      }>('/api/poll-tick');
      setSnapshot(data.state);
      if (data.results.length > 0) {
        setLastAction(data.results[data.results.length - 1]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Poll tick failed');
    } finally {
      setBusy(false);
    }
  };

  const handleVerify = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{
        results: VerifyResult[];
        state: EngineSnapshot;
      }>('/api/verify');
      setSnapshot(data.state);
      setVerifyResults(data.results);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Verify failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sayText.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{
        reply: string;
        mode: string;
        state: EngineSnapshot;
      }>('/api/say', { text: sayText });
      setSayResult({ reply: data.reply, mode: data.mode });
      setSnapshot(data.state);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Say test failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteInput.trim() || !currentTarget) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{ state: EngineSnapshot }>('/api/note', {
        note: noteInput,
        channelId: noteScope === 'all' ? 'all' : currentTarget.channel,
      });
      setSnapshot(data.state);
      setNoteInput('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to add note');
    } finally {
      setBusy(false);
    }
  };

  const handleSummarize = async () => {
    if (!currentTarget) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{ state: EngineSnapshot }>('/api/summarize', {
        channelId: currentTarget.channel,
      });
      setSnapshot(data.state);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Summarize failed');
    } finally {
      setBusy(false);
    }
  };

  const handleForget = async (target: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{ state: EngineSnapshot }>('/api/forget', {
        target,
      });
      setSnapshot(data.state);
      setLastAction(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Forget failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    if (!currentTarget) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const data = await postJson<{ state: EngineSnapshot }>('/api/sync', {
        channelId: currentTarget.channel,
      });
      setSnapshot(data.state);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setBusy(false);
    }
  };

  if (!snapshot || !currentTarget) {
    return (
      <div className="empty-state">
        {errorMsg ? `Error: ${errorMsg}` : 'Loading DC-AI workspace...'}
      </div>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-header">
          <div className="brand-title">
            <Bot size={18} />
            <span>DC-AI</span>
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <span
              className={`badge ${
                snapshot.discordConnected ? 'badge-green' : 'badge-amber'
              }`}
            >
              {snapshot.transport === 'discord-api'
                ? 'Discord API'
                : snapshot.transport === 'cdp'
                  ? 'Discord CDP'
                  : 'Local Sim'}
            </span>
            <span
              className={`badge ${
                snapshot.apiConfigured ? 'badge-green' : 'badge-amber'
              }`}
            >
              {snapshot.apiConfigured ? 'LLM Live' : 'Stub LLM'}
            </span>
          </div>
        </div>

        <div>
          <div className="section-label">Targets</div>
          <div className="target-list">
            {snapshot.targets.map((t) => (
              <div
                key={t.channel}
                role="button"
                tabIndex={0}
                className={`target-item ${
                  currentTarget.channel === t.channel ? 'selected' : ''
                }`}
                onClick={() => setSelectedChannel(t.channel)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    setSelectedChannel(t.channel);
                  }
                }}
              >
                <div className="target-row">
                  <span className="target-name">
                    {t.label === 'dm' ? (
                      <MessageSquare size={14} />
                    ) : (
                      <Hash size={14} />
                    )}
                    {t.displayName}
                  </span>
                  {t.unread === 'unread' && (
                    <span className="unread-dot" title="Unread messages" />
                  )}
                </div>
                <div className="target-row">
                  <span className="badge">
                    {t.active ? 'Watched' : 'Standby'}
                  </span>
                  <span className="channel-sub">{t.messages.length} msgs</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div>
          <div className="section-label">Runtime Flags</div>
          <div className="control-group">
            <label className="toggle-row">
              <span>Dry-Run (drafts only)</span>
              <input
                type="checkbox"
                checked={snapshot.config.dryRun}
                disabled={busy}
                onChange={(e) => updateConfig({ dryRun: e.target.checked })}
              />
            </label>
            <label className="toggle-row">
              <span>Quoted Reply (--quote)</span>
              <input
                type="checkbox"
                checked={snapshot.config.quote}
                disabled={busy}
                onChange={(e) => updateConfig({ quote: e.target.checked })}
              />
            </label>
            <label className="toggle-row">
              <span>Include DM (--with-dm)</span>
              <input
                type="checkbox"
                checked={snapshot.config.withDm}
                disabled={busy}
                onChange={(e) => updateConfig({ withDm: e.target.checked })}
              />
            </label>
            <label className="toggle-row">
              <span>Include Server 2</span>
              <input
                type="checkbox"
                checked={snapshot.config.withServer2}
                disabled={busy}
                onChange={(e) => updateConfig({ withServer2: e.target.checked })}
              />
            </label>
            <label className="toggle-row">
              <span>Auto-Poll ({snapshot.config.pollSeconds}s)</span>
              <input
                type="checkbox"
                checked={snapshot.config.polling}
                disabled={busy}
                onChange={(e) => updateConfig({ polling: e.target.checked })}
              />
            </label>
          </div>
        </div>

        <div className="control-group">
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={handlePollTick}
          >
            <Play size={14} />
            Run Poll Tick
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={handleVerify}
          >
            <CheckCircle2 size={14} />
            Verify Targets (--verify)
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={openSettings}
          >
            <Settings size={14} />
            All Settings & APIs
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={fetchState}
          >
            <RefreshCw size={14} />
            Refresh State
          </button>
        </div>

        {verifyResults && (
          <div className="panel-card">
            <div className="section-label">Target Verification</div>
            {verifyResults.map((v) => (
              <div key={v.channel} className="verify-row">
                <span>{v.label}</span>
                <span className={`badge ${v.ok ? 'badge-green' : 'badge-red'}`}>
                  {v.ok ? `OK (${v.renderedRows})` : 'FAIL'}
                </span>
              </div>
            ))}
          </div>
        )}
      </aside>

      <main className="main-pane">
        <header className="channel-header">
          <div className="channel-meta">
            <div className="channel-title">
              {currentTarget.label === 'dm' ? (
                <MessageSquare size={16} />
              ) : (
                <Hash size={16} />
              )}
              <span>{currentTarget.displayName}</span>
              <span
                className={`badge ${
                  snapshot.config.dryRun ? 'badge-amber' : 'badge-green'
                }`}
              >
                {snapshot.config.dryRun ? 'DRY-RUN' : 'LIVE'}
              </span>
            </div>
            <span className="channel-sub">
              /channels/{currentTarget.path} · model: {snapshot.model}
            </span>
          </div>

          <div className="header-actions">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={openSettings}
            >
              <Settings size={14} />
              Settings
            </button>
            {snapshot.discordConnected && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={handleSync}
              >
                <RefreshCw size={14} />
                Sync Discord
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={handleReplyNow}
            >
              <Sparkles size={14} />
              Reply Now (--reply-now)
            </button>
          </div>
        </header>

        {!snapshot.discordConnected && (
          <div className="draft-banner">
            <div>
              <strong>Local Workspace Mode:</strong> Transport is set to{' '}
              <code>{snapshot.transport}</code> (or no <code>DISCORD_TOKEN</code>{' '}
              / <code>DISCORD_CDP_URL</code> is configured), so messages stay
              local. Open <strong>Settings</strong> to switch transports or
              configure endpoints and target IDs.
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="draft-banner">
            <strong>Error:</strong> {errorMsg}
          </div>
        )}

        <div className="messages-area">
          {currentTarget.messages.length === 0 ? (
            <div className="empty-state">No messages in this channel yet.</div>
          ) : (
            currentTarget.messages.map((m) => (
              <div
                key={m.id}
                className={`message-card ${m.mine ? 'mine' : ''}`}
              >
                {m.replyToId && (
                  <div className="reply-quote">
                    <CornerUpLeft size={12} />
                    <span>
                      Replying to <strong>{m.replyToAuthor || 'user'}</strong>:{' '}
                      {m.replyToText}
                    </span>
                  </div>
                )}
                <div className="message-head">
                  <span className={`message-author ${m.mine ? 'mine' : ''}`}>
                    {m.author}
                  </span>
                  <span className="message-time">
                    {new Date(m.ts).toLocaleTimeString()} · #{m.id.slice(-6)}
                  </span>
                </div>
                <div className="message-body">{m.text}</div>
              </div>
            ))
          )}
        </div>

        {lastAction && lastAction.targetId === currentTarget.channel && (
          <div className="draft-banner">
            <div>
              <strong>
                {lastAction.status === 'drafted'
                  ? 'Dry-Run Draft (not sent)'
                  : `Action: ${lastAction.status}`}
              </strong>{' '}
              {lastAction.mode && (
                <span className="badge">{lastAction.mode}</span>
              )}
            </div>
            {lastAction.reply && <div>“{lastAction.reply}”</div>}
          </div>
        )}

        {snapshot.discordConnected ? (
          <div className="composer-bar">
            <div className="channel-sub">
              Connected to live Discord via <strong>{snapshot.transport}</strong>{' '}
              as <strong>{snapshot.config.me}</strong>. Use{' '}
              <strong>Sync Discord</strong>, <strong>Reply Now</strong>, or{' '}
              <strong>Auto-Poll</strong> to interact with live messages.
            </div>
          </div>
        ) : (
          <form className="composer-bar" onSubmit={handleInjectMessage}>
            <div className="composer-row">
              <select
                className="select"
                value={simMine ? 'me' : 'them'}
                onChange={(e) => setSimMine(e.target.value === 'me')}
              >
                <option value="them">Simulate Incoming</option>
                <option value="me">Send as {snapshot.config.me}</option>
              </select>
              {!simMine && (
                <input
                  className="input"
                  style={{ width: 120 }}
                  placeholder="Author"
                  value={simAuthor}
                  onChange={(e) => setSimAuthor(e.target.value)}
                />
              )}
              <input
                className="input grow"
                placeholder={`Post a message to ${currentTarget.displayName}...`}
                value={simText}
                onChange={(e) => setSimText(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy || !simText.trim()}
              >
                <Send size={14} />
                Post
              </button>
            </div>
          </form>
        )}
      </main>

      <aside className="right-pane">
        <div className="tabs">
          <button
            type="button"
            className={`tab-btn ${rightTab === 'memory' ? 'active' : ''}`}
            onClick={() => setRightTab('memory')}
          >
            <Database size={12} /> Memory
          </button>
          <button
            type="button"
            className={`tab-btn ${rightTab === 'say' ? 'active' : ''}`}
            onClick={() => setRightTab('say')}
          >
            <Sparkles size={12} /> --say
          </button>
          <button
            type="button"
            className={`tab-btn ${rightTab === 'logs' ? 'active' : ''}`}
            onClick={() => setRightTab('logs')}
          >
            <Activity size={12} /> Logs ({snapshot.logs.length})
          </button>
        </div>

        <div className="right-content">
          {rightTab === 'memory' && (
            <>
              <div className="panel-card">
                <div className="section-label">Channel Memory</div>
                <div className="kv-grid">
                  <span className="kv-label">Stored turns</span>
                  <span className="kv-value">
                    {currentTarget.memory.messages.length}
                  </span>
                  <span className="kv-label">Archived IDs</span>
                  <span className="kv-value">
                    {currentTarget.memory.archived.length}
                  </span>
                  <span className="kv-label">last_replied</span>
                  <span className="kv-value">
                    {currentTarget.memory.last_replied || '-'}
                  </span>
                  <span className="kv-label">last_seen</span>
                  <span className="kv-value">
                    {currentTarget.memory.last_seen || '-'}
                  </span>
                </div>
              </div>

              <div className="panel-card">
                <div className="section-label">Rolling Summary</div>
                <div className="message-body" style={{ fontSize: 12 }}>
                  {currentTarget.memory.summary ||
                    `No compressed summary yet. Trigger --summarize or accumulate >${snapshot.config.compressAfter} turns.`}
                </div>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={handleSummarize}
                >
                  Force Compress (--summarize)
                </button>
              </div>

              <div className="panel-card">
                <div className="section-label">
                  Notes ({currentTarget.memory.notes.length})
                </div>
                {currentTarget.memory.notes.length > 0 ? (
                  <ul className="note-list">
                    {currentTarget.memory.notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                ) : (
                  <div className="kv-label" style={{ fontSize: 12 }}>
                    No facts taught yet.
                  </div>
                )}
                <form onSubmit={handleAddNote} className="control-group">
                  <input
                    className="input"
                    placeholder="e.g. he's my cousin, 17"
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                  />
                  <div className="composer-row">
                    <select
                      className="select grow"
                      value={noteScope}
                      onChange={(e) =>
                        setNoteScope(e.target.value as 'selected' | 'all')
                      }
                    >
                      <option value="selected">Selected Channel</option>
                      <option value="all">All Targets</option>
                    </select>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={busy || !noteInput.trim()}
                    >
                      Add Note
                    </button>
                  </div>
                </form>
              </div>

              <div className="panel-card">
                <div className="section-label">Forget Memory (--forget)</div>
                <div className="composer-row">
                  <button
                    type="button"
                    className="btn btn-danger grow"
                    disabled={busy}
                    onClick={() => handleForget(currentTarget.channel)}
                  >
                    <Trash2 size={13} />
                    Forget Channel
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger grow"
                    disabled={busy}
                    onClick={() => handleForget('all')}
                  >
                    <Trash2 size={13} />
                    Forget All
                  </button>
                </div>
              </div>
            </>
          )}

          {rightTab === 'say' && (
            <div className="panel-card">
              <div className="section-label">Quick Persona Test (--say)</div>
              <form onSubmit={handleSay} className="control-group">
                <textarea
                  className="textarea"
                  rows={3}
                  placeholder="Enter a test message..."
                  value={sayText}
                  onChange={(e) => setSayText(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !sayText.trim()}
                >
                  <Sparkles size={14} />
                  Generate Reply
                </button>
              </form>
              {sayResult && (
                <div className="panel-card">
                  <div className="target-row">
                    <span className="section-label" style={{ margin: 0 }}>
                      Model Output
                    </span>
                    <span className="badge">{sayResult.mode}</span>
                  </div>
                  <div className="message-body">{sayResult.reply}</div>
                </div>
              )}
              <div className="kv-label" style={{ fontSize: 12 }}>
                Endpoint: {snapshot.apiUrl}
              </div>
              <div className="kv-label" style={{ fontSize: 12 }}>
                Model: {snapshot.model}
              </div>
            </div>
          )}

          {rightTab === 'logs' && (
            <div className="panel-card">
              <div className="section-label">Activity Log</div>
              <div className="log-box">
                {snapshot.logs.length > 0
                  ? snapshot.logs.join('\n')
                  : 'No logs recorded yet.'}
              </div>
            </div>
          )}
        </div>
      </aside>

      {settingsOpen && draftConfig && (
        <div
          className="modal-backdrop"
          onClick={() => setSettingsOpen(false)}
          role="presentation"
        >
          <div
            className="modal-panel"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="DC-AI Settings"
          >
            <div className="modal-header">
              <div className="modal-title">
                <Settings size={16} />
                <span>DC-AI Settings & API Configuration</span>
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => setSettingsOpen(false)}
              >
                <X size={14} />
                Close
              </button>
            </div>

            <div className="tabs">
              <button
                type="button"
                className={`tab-btn ${settingsTab === 'ai' ? 'active' : ''}`}
                onClick={() => setSettingsTab('ai')}
              >
                AI & Model API
              </button>
              <button
                type="button"
                className={`tab-btn ${settingsTab === 'discord' ? 'active' : ''}`}
                onClick={() => setSettingsTab('discord')}
              >
                Discord & Targets
              </button>
              <button
                type="button"
                className={`tab-btn ${settingsTab === 'behavior' ? 'active' : ''}`}
                onClick={() => setSettingsTab('behavior')}
              >
                Behavior & Memory
              </button>
            </div>

            <div className="modal-body">
              {settingsSavedMsg && (
                <div className="badge badge-green">{settingsSavedMsg}</div>
              )}

              {settingsTab === 'ai' && (
                <>
                  <div className="panel-card">
                    <div className="target-row">
                      <span className="section-label" style={{ margin: 0 }}>
                        LLM Provider Endpoint & Model
                      </span>
                      <span
                        className={`badge ${
                          snapshot.apiConfigured ? 'badge-green' : 'badge-amber'
                        }`}
                      >
                        {snapshot.apiConfigured
                          ? 'API Key loaded from server env'
                          : 'No API Key in server env (using stub)'}
                      </span>
                    </div>

                    <div className="field">
                      <span className="field-label">Quick API Presets</span>
                      <div className="preset-row">
                        {API_PRESETS.map((p) => (
                          <button
                            key={p.label}
                            type="button"
                            className="chip-btn"
                            onClick={() =>
                              setDraftConfig({
                                ...draftConfig,
                                apiUrl: p.url,
                                model: p.model,
                              })
                            }
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="field-grid">
                      <label className="field">
                        <span className="field-label">
                          Chat Completions API URL
                        </span>
                        <input
                          className="input"
                          value={draftConfig.apiUrl}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              apiUrl: e.target.value,
                            })
                          }
                          placeholder="https://tokenharbor.ai/v1/chat/completions"
                        />
                        <span className="field-hint">
                          Supports any OpenAI-compatible /v1 or /chat/completions
                          URL
                        </span>
                      </label>

                      <label className="field">
                        <span className="field-label">Model ID</span>
                        <input
                          className="input"
                          value={draftConfig.model}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              model: e.target.value,
                            })
                          }
                          placeholder="deepseek-v4.1-flash:free"
                        />
                      </label>

                      <label className="field">
                        <span className="field-label">
                          Temperature ({draftConfig.temperature})
                        </span>
                        <input
                          type="number"
                          step="0.05"
                          min="0"
                          max="2"
                          className="input"
                          value={draftConfig.temperature}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              temperature: Number(e.target.value),
                            })
                          }
                        />
                      </label>

                      <label className="field">
                        <span className="field-label">Max Tokens</span>
                        <input
                          type="number"
                          min="16"
                          max="2000"
                          className="input"
                          value={draftConfig.maxTokens}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              maxTokens: Number(e.target.value),
                            })
                          }
                        />
                      </label>
                    </div>
                  </div>

                  <div className="panel-card">
                    <div className="target-row">
                      <span className="section-label" style={{ margin: 0 }}>
                        System Persona Prompt
                      </span>
                      <span className="field-hint">
                        Use {'{me}'} for your active username
                      </span>
                    </div>
                    <textarea
                      className="textarea"
                      rows={9}
                      value={draftConfig.persona}
                      onChange={(e) =>
                        setDraftConfig({
                          ...draftConfig,
                          persona: e.target.value,
                        })
                      }
                    />
                  </div>
                </>
              )}

              {settingsTab === 'discord' && (
                <>
                  <div className="panel-card">
                    <div className="target-row">
                      <span className="section-label" style={{ margin: 0 }}>
                        Discord Transport
                      </span>
                      <span
                        className={`badge ${
                          snapshot.discordConnected ? 'badge-green' : 'badge-amber'
                        }`}
                      >
                        Active: {snapshot.transport}
                      </span>
                    </div>

                    <div className="field-grid">
                      <label className="field">
                        <span className="field-label">Transport Mode</span>
                        <select
                          className="select"
                          value={draftConfig.transportMode}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              transportMode: e.target.value as EngineConfig['transportMode'],
                            })
                          }
                        >
                          <option value="auto">
                            Auto (Discord Token → CDP → Simulator)
                          </option>
                          <option value="discord-api">
                            Discord REST API v10
                          </option>
                          <option value="cdp">
                            Local Discord CDP (DevTools)
                          </option>
                          <option value="simulator">
                            Local Simulator (Offline Testing)
                          </option>
                        </select>
                      </label>

                      <label className="field">
                        <span className="field-label">Token Auth Scheme</span>
                        <select
                          className="select"
                          value={draftConfig.discordTokenType}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              discordTokenType: e.target
                                .value as EngineConfig['discordTokenType'],
                            })
                          }
                        >
                          <option value="auto">
                            Auto (Bot → User fallback on 401)
                          </option>
                          <option value="bot">Bot Token (Bot ...)</option>
                          <option value="user">User Token (Raw)</option>
                        </select>
                      </label>

                      <label className="field" style={{ gridColumn: '1 / -1' }}>
                        <span className="field-label">
                          Chrome DevTools CDP URL (for local Discord app)
                        </span>
                        <input
                          className="input"
                          value={draftConfig.discordCdpUrl}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              discordCdpUrl: e.target.value,
                            })
                          }
                          placeholder="http://127.0.0.1:9222"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="panel-card">
                    <div className="section-label">
                      Configured Discord Targets
                    </div>
                    {snapshot.targets.map((t) => {
                      const edit = targetEdits[t.channel] || {
                        displayName: t.displayName,
                        channel: t.channel,
                        guild: t.guild,
                        user: t.user,
                      };
                      return (
                        <div key={t.channel} className="target-editor-card">
                          <div className="target-row">
                            <strong>
                              {t.label}{' '}
                              {t.isBuiltin ? '(Built-in)' : '(Custom)'}
                            </strong>
                            <div className="header-actions">
                              {t.label === 'dm' && edit.user && (
                                <button
                                  type="button"
                                  className="btn"
                                  disabled={busy || !snapshot.discordConnected}
                                  onClick={() => handleResolveDm(edit.user)}
                                >
                                  Resolve DM from User ID
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-primary"
                                disabled={busy}
                                onClick={() =>
                                  handleSaveTarget(t.channel, t.label)
                                }
                              >
                                <Save size={12} />
                                Save Target
                              </button>
                              {!t.isBuiltin && (
                                <button
                                  type="button"
                                  className="btn btn-danger"
                                  disabled={busy}
                                  onClick={() => handleRemoveTarget(t.channel)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="field-grid">
                            <label className="field">
                              <span className="field-label">Display Name</span>
                              <input
                                className="input"
                                value={edit.displayName}
                                onChange={(e) =>
                                  setTargetEdits({
                                    ...targetEdits,
                                    [t.channel]: {
                                      ...edit,
                                      displayName: e.target.value,
                                    },
                                  })
                                }
                              />
                            </label>
                            <label className="field">
                              <span className="field-label">Channel ID</span>
                              <input
                                className="input"
                                value={edit.channel}
                                onChange={(e) =>
                                  setTargetEdits({
                                    ...targetEdits,
                                    [t.channel]: {
                                      ...edit,
                                      channel: e.target.value,
                                    },
                                  })
                                }
                              />
                            </label>
                            <label className="field">
                              <span className="field-label">
                                Guild / Server ID
                              </span>
                              <input
                                className="input"
                                value={edit.guild}
                                onChange={(e) =>
                                  setTargetEdits({
                                    ...targetEdits,
                                    [t.channel]: {
                                      ...edit,
                                      guild: e.target.value,
                                    },
                                  })
                                }
                              />
                            </label>
                            <label className="field">
                              <span className="field-label">
                                Recipient User ID (DM)
                              </span>
                              <input
                                className="input"
                                value={edit.user}
                                onChange={(e) =>
                                  setTargetEdits({
                                    ...targetEdits,
                                    [t.channel]: {
                                      ...edit,
                                      user: e.target.value,
                                    },
                                  })
                                }
                              />
                            </label>
                          </div>
                        </div>
                      );
                    })}

                    <form
                      onSubmit={handleAddCustomTarget}
                      className="target-editor-card"
                    >
                      <div className="section-label" style={{ margin: 0 }}>
                        Add Custom Channel / DM Target
                      </div>
                      <div className="field-grid">
                        <input
                          className="input"
                          placeholder="Label (e.g. general)"
                          value={newTarget.label}
                          onChange={(e) =>
                            setNewTarget({ ...newTarget, label: e.target.value })
                          }
                        />
                        <input
                          className="input"
                          placeholder="Display Name (e.g. #general)"
                          value={newTarget.displayName}
                          onChange={(e) =>
                            setNewTarget({
                              ...newTarget,
                              displayName: e.target.value,
                            })
                          }
                        />
                        <input
                          className="input"
                          placeholder="Channel ID *"
                          value={newTarget.channel}
                          onChange={(e) =>
                            setNewTarget({
                              ...newTarget,
                              channel: e.target.value,
                            })
                          }
                        />
                        <input
                          className="input"
                          placeholder="Guild ID (or leave blank for DM)"
                          value={newTarget.guild}
                          onChange={(e) =>
                            setNewTarget({ ...newTarget, guild: e.target.value })
                          }
                        />
                      </div>
                      <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={busy || !newTarget.channel.trim()}
                      >
                        <Plus size={14} />
                        Add Target
                      </button>
                    </form>
                  </div>
                </>
              )}

              {settingsTab === 'behavior' && (
                <>
                  <div className="panel-card">
                    <div className="section-label">Persona & Polling</div>
                    <div className="field-grid">
                      <label className="field">
                        <span className="field-label">
                          Persona Name ({'{me}'})
                        </span>
                        <input
                          className="input"
                          value={draftConfig.me}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              me: e.target.value,
                            })
                          }
                        />
                      </label>

                      <label className="field">
                        <span className="field-label">
                          Poll Interval (seconds)
                        </span>
                        <input
                          type="number"
                          min="1"
                          max="300"
                          className="input"
                          value={draftConfig.pollSeconds}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              pollSeconds: Number(e.target.value),
                            })
                          }
                        />
                      </label>
                    </div>

                    <div className="control-group">
                      <label className="toggle-row">
                        <span>Safe Dry-Run Mode (drafts only, never sends)</span>
                        <input
                          type="checkbox"
                          checked={draftConfig.dryRun}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              dryRun: e.target.checked,
                            })
                          }
                        />
                      </label>
                      <label className="toggle-row">
                        <span>Quoted Replies (--quote)</span>
                        <input
                          type="checkbox"
                          checked={draftConfig.quote}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              quote: e.target.checked,
                            })
                          }
                        />
                      </label>
                      <label className="toggle-row">
                        <span>Watch DM Target (--with-dm)</span>
                        <input
                          type="checkbox"
                          checked={draftConfig.withDm}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              withDm: e.target.checked,
                            })
                          }
                        />
                      </label>
                      <label className="toggle-row">
                        <span>Watch Server 2 Target (--with-server2)</span>
                        <input
                          type="checkbox"
                          checked={draftConfig.withServer2}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              withServer2: e.target.checked,
                            })
                          }
                        />
                      </label>
                      <label className="toggle-row">
                        <span>Background Auto-Poll Active</span>
                        <input
                          type="checkbox"
                          checked={draftConfig.polling}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              polling: e.target.checked,
                            })
                          }
                        />
                      </label>
                    </div>
                  </div>

                  <div className="panel-card">
                    <div className="section-label">Memory Window & Compression</div>
                    <div className="field-grid">
                      <label className="field">
                        <span className="field-label">
                          Context History Turns (MAX_HISTORY)
                        </span>
                        <input
                          type="number"
                          min="1"
                          max="50"
                          className="input"
                          value={draftConfig.maxHistory}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              maxHistory: Number(e.target.value),
                            })
                          }
                        />
                      </label>

                      <label className="field">
                        <span className="field-label">
                          Compress After Turns (COMPRESS_AFTER)
                        </span>
                        <input
                          type="number"
                          min="10"
                          max="500"
                          className="input"
                          value={draftConfig.compressAfter}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              compressAfter: Number(e.target.value),
                            })
                          }
                        />
                      </label>

                      <label className="field">
                        <span className="field-label">
                          Keep Recent Turns (KEEP_RECENT)
                        </span>
                        <input
                          type="number"
                          min="5"
                          max="100"
                          className="input"
                          value={draftConfig.keepRecent}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              keepRecent: Number(e.target.value),
                            })
                          }
                        />
                      </label>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="modal-footer">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={handleResetSettings}
              >
                <RotateCcw size={14} />
                Reset Defaults
              </button>
              <div className="header-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setSettingsOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy}
                  onClick={handleSaveAllSettings}
                >
                  <Save size={14} />
                  Save Settings
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
