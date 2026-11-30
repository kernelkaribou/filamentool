import express from 'express';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { openStore } from './db.js';
import { AppError, object } from './validation.js';

export function createApp(store) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    });
    next();
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (['GET', 'HEAD'].includes(req.method)) return next();
    if (!req.is('application/json')) return next(new AppError('Requests must use application/json.', 415));
    next();
  });
  app.get('/api/health', (req, res) => {
    store.state();
    res.json({ status: 'ok' });
  });
  app.get('/api/state', (req, res) => res.json(store.state()));
  app.use('/api', express.json({ limit: '64kb' }));
  function mutate(action) {
    return (req, res) => {
      const { expectedRevision, ...payload } = object(req.body);
      if (req.params.id) payload.id = req.params.id;
      res.json(store.mutate(action, payload, expectedRevision));
    };
  }
  for (const [resource, singular] of [['filaments', 'filament'], ['printers', 'printer'], ['toolheads', 'toolhead']]) {
    app.post(`/api/${resource}`, mutate(`${singular}.create`));
    app.patch(`/api/${resource}/:id`, mutate(`${singular}.update`));
    app.delete(`/api/${resource}/:id`, mutate(`${singular}.delete`));
  }
  for (const action of ['assign', 'unload', 'move']) app.post(`/api/${action}`, mutate(action));
  app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
  app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url)), { etag: false, maxAge: 0 }));
  app.use((req, res) => res.status(404).send('Page not found.'));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    let status = error instanceof AppError ? error.status : 500;
    let message = error.message;
    if (error.type === 'entity.too.large') {
      status = 413;
      message = 'Request exceeds the 64 KB limit.';
    } else if (error.type === 'entity.parse.failed') {
      status = 400;
      message = 'Request contains invalid JSON.';
    } else if (error.type === 'charset.unsupported' || error.type === 'encoding.unsupported') {
      status = 415;
      message = 'Unsupported request encoding.';
    }
    if (status === 500) {
      console.error(error);
      message = 'Unable to save or load data. Check the server logs.';
    }
    res.status(status).json({ error: message });
  });
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
  const store = openStore(process.env.DB_PATH || resolve('data/filament-manager.sqlite'));
  const server = createApp(store)
    .listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Filamentool listening on port ${port}`));
  function shutdown() {
    server.close(() => {
      store.close();
      process.exit(0);
    });
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
