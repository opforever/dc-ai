import express, { type Express } from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  ALL_TARGETS,
  DcAiEngine,
  type EngineConfig,
  type EngineOptions,
} from './src/server/dcAiEngine.js';

export function createApp(engineOptions?: EngineOptions): {
  app: Express;
  engine: DcAiEngine;
  stopPolling: () => void;
} {
  const app = express();
  app.use(express.json());

  const engine = new DcAiEngine(engineOptions);
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let activePollMs = 0;
  let pollInFlight = false;

  const syncPollTimer = () => {
    const desiredMs = engine.config.pollSeconds * 1000;
    if (engine.config.polling && (!pollTimer || activePollMs !== desiredMs)) {
      if (pollTimer) clearInterval(pollTimer);
      activePollMs = desiredMs;
      pollTimer = setInterval(async () => {
        if (pollInFlight) return;
        pollInFlight = true;
        try {
          await engine.pollTick();
        } catch (err) {
          engine.log(
            `loop error: ${err instanceof Error ? err.message : String(err)}`,
          );
        } finally {
          pollInFlight = false;
        }
      }, desiredMs);
    } else if (!engine.config.polling && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
      activePollMs = 0;
    }
  };

  const stopPolling = () => {
    engine.config.polling = false;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      apiConfigured: Boolean(engine.getApiKey()),
      transport: engine.getTransportKind(),
      discordConnected: engine.getTransportKind() !== 'simulator',
      activeTargets: engine.getActiveTargets().map((t) => t.label),
      dryRun: engine.config.dryRun,
      polling: engine.config.polling,
    });
  });

  app.get('/api/state', (_req, res) => {
    res.json(engine.getSnapshot());
  });

  app.post('/api/config', (req, res) => {
    const body = (req.body || {}) as Partial<EngineConfig>;
    engine.applyConfigPatch(body, true);
    syncPollTimer();
    engine.log(
      `config updated: mode=${engine.config.dryRun ? 'DRY-RUN' : 'LIVE'}, quote=${engine.config.quote}, polling=${engine.config.polling} (${engine.config.pollSeconds}s), model=${engine.config.model}`,
    );
    res.json(engine.getSnapshot());
  });

  app.post('/api/reset-settings', (_req, res) => {
    engine.resetSettings();
    syncPollTimer();
    res.json(engine.getSnapshot());
  });

  app.post('/api/targets', (req, res) => {
    try {
      const body = (req.body || {}) as {
        action?: 'upsert' | 'remove';
        channel?: string;
        originalChannel?: string;
        label?: string;
        displayName?: string;
        guild?: string;
        user?: string;
        enabled?: boolean;
      };
      if (body.action === 'remove') {
        if (!body.channel) {
          res.status(400).json({ error: 'channel is required' });
          return;
        }
        const removed = engine.removeTarget(body.channel);
        if (!removed) {
          res.status(400).json({ error: 'Cannot remove built-in or unknown target' });
          return;
        }
        res.json({ state: engine.getSnapshot() });
        return;
      }

      if (!body.channel || !body.channel.trim()) {
        res.status(400).json({ error: 'channel is required' });
        return;
      }
      const target = engine.upsertTarget({
        originalChannel: body.originalChannel,
        label: body.label || body.channel,
        displayName: body.displayName || body.label || body.channel,
        channel: body.channel,
        guild: body.guild,
        user: body.user,
        enabled: body.enabled,
      });
      res.json({ target, state: engine.getSnapshot() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/resolve-dm', async (req, res) => {
    try {
      const { userId } = (req.body || {}) as { userId?: string };
      if (!userId || !userId.trim()) {
        res.status(400).json({ error: 'userId is required' });
        return;
      }
      const channelId = await engine.resolveDmForUser(userId);
      if (!channelId) {
        res.status(404).json({ error: 'Could not resolve DM channel for that user ID' });
        return;
      }
      res.json({ channelId, state: engine.getSnapshot() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/verify', async (_req, res) => {
    try {
      const results = await engine.verifyTargets();
      res.json({ results, state: engine.getSnapshot() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/sync', async (req, res) => {
    try {
      const { channelId } = (req.body || {}) as { channelId?: string };
      if (channelId) {
        await engine.syncChannel(channelId);
      } else {
        for (const t of engine.getActiveTargets()) {
          await engine.syncChannel(t.channel);
        }
      }
      res.json({ state: engine.getSnapshot() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/say', async (req, res) => {
    try {
      const { text, author } = (req.body || {}) as {
        text?: string;
        author?: string;
      };
      if (!text || !text.trim()) {
        res.status(400).json({ error: 'text is required' });
        return;
      }
      const result = await engine.sayTest(text, author || 'someone');
      res.json({ ...result, state: engine.getSnapshot() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/messages', (req, res) => {
    try {
      const { channelId, author, text, mine } = (req.body || {}) as {
        channelId?: string;
        author?: string;
        text?: string;
        mine?: boolean;
      };
      if (!channelId || !text || !text.trim()) {
        res.status(400).json({ error: 'channelId and text are required' });
        return;
      }
      const message = engine.injectMessage(
        channelId,
        author || 'someone',
        text,
        Boolean(mine),
      );
      res.json({ message, state: engine.getSnapshot() });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/reply-now', async (req, res) => {
    try {
      const { channelId, dryRun, quote } = (req.body || {}) as {
        channelId?: string;
        dryRun?: boolean;
        quote?: boolean;
      };
      const target =
        (channelId ? engine.getTargetByChannel(channelId) : undefined) ||
        engine.getActiveTargets()[0] ||
        ALL_TARGETS[0];

      const result = await engine.handleTarget(target, {
        dryRun,
        quote,
        force: true,
      });
      res.json({ result, state: engine.getSnapshot() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/poll-tick', async (_req, res) => {
    try {
      const results = await engine.pollTick();
      res.json({ results, state: engine.getSnapshot() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/note', (req, res) => {
    const { note, channelId } = (req.body || {}) as {
      note?: string;
      channelId?: string;
    };
    if (!note || !note.trim()) {
      res.status(400).json({ error: 'note is required' });
      return;
    }
    const channels = engine.addNote(note, channelId || 'active');
    res.json({ channels, state: engine.getSnapshot() });
  });

  app.post('/api/forget', (req, res) => {
    const { target } = (req.body || {}) as { target?: string };
    const cleared = engine.forgetMemory(target || 'all');
    res.json({ cleared, state: engine.getSnapshot() });
  });

  app.post('/api/summarize', async (req, res) => {
    try {
      const { channelId } = (req.body || {}) as { channelId?: string };
      const targets =
        channelId && channelId !== 'all'
          ? [channelId]
          : engine.getActiveTargets().map((t) => t.channel);
      const results: Record<string, unknown> = {};
      for (const cid of targets) {
        results[cid] = await engine.maybeCompress(cid, true);
      }
      res.json({ results, state: engine.getSnapshot() });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return { app, engine, stopPolling };
}

async function startServer() {
  const { app } = createApp();
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    const distDir = path.join(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`DC-AI server listening on http://0.0.0.0:${port}`);
  });
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMainModule) {
  startServer().catch((err) => {
    console.error('Failed to start DC-AI server:', err);
    process.exit(1);
  });
}
