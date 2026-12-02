import express from 'express';
import path from 'path';
import { pathToFileURL } from 'url';

export function createApiApp() {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/health', (_req, res) => {
    res.status(200).json({
      success: true,
      service: 'press-ready-art-admin',
      database: 'supabase',
      checkedAt: new Date().toISOString(),
    });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({
      success: false,
      error: 'API endpoint not found. Admin workflows are handled directly by Supabase.',
    });
  });

  return app;
}

export async function startServer() {
  const app = createApiApp();
  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const port = Number.parseInt(process.env.PORT || '3000', 10);
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`Press Ready Art Admin server listening on port ${port}`);
  });
  return server;
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint && process.env.VITEST !== 'true') {
  void startServer();
}
