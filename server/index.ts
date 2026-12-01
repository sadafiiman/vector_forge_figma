import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config } from './config';
import { projectsRouter } from './routes/projects';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'content-type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.use('/api/projects', projectsRouter);

  const ALLOWED = new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp', '.html', '.zip', '.json.txt']);
  app.use('/media', (req, res, next) => {
    const relative = decodeURIComponent(req.path.replace(/^\/+/, ''));
    const resolved = path.resolve(config.dataDir, relative);
    if (!resolved.startsWith(path.resolve(config.dataDir) + path.sep)) {
      return res.status(403).end();
    }
    const ext = path.extname(resolved).toLowerCase();
    if (!ALLOWED.has(ext)) return res.status(404).end();
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(resolved, (error) => {
      if (error) next();
    });
  });

  if (fs.existsSync(config.publicDir)) {
    app.use(express.static(config.publicDir, { index: false }));
    app.get(/^(?!\/api|\/media).*/, (_req, res) => {
      res.sendFile(path.join(config.publicDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res
        .type('text/plain')
        .send('Vector Forge API is running. Build the client with `npm run build` or use `npm run dev` for the Vite dev server.');
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    // eslint-disable-next-line no-console
    console.error('[vector-forge]', error);
    res.status(500).json({ error: error.message });
  });

  return app;
}

const isMain = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (isMain || process.env.START_SERVER === '1') {
  const app = createApp();
  app.listen(config.port, config.host, () => {
    // eslint-disable-next-line no-console
    console.log(`Vector Forge API listening on http://${config.host}:${config.port}`);
    // eslint-disable-next-line no-console
    console.log(`Data directory: ${config.dataDir}`);
  });
}

export default createApp;
