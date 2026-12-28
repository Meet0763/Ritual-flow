import os from 'node:os';
import { initDb } from './db.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

const db = initDb();
const app = createApp(db);

function getLanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) return iface.address;
    }
  }
  return 'localhost';
}

const server = app.listen(PORT, HOST, () => {
  console.log(`RitualFlow running locally:  http://localhost:${PORT}`);
  console.log(`RitualFlow on local Wi-Fi:   http://${getLanIp()}:${PORT}`);
});

let shuttingDown = false;

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;

  const forceTimer = setTimeout(() => {
    server.closeAllConnections?.();
    db.close();
    process.exit(1);
  }, 5000);
  forceTimer.unref();

  server.closeIdleConnections?.();
  server.close(() => {
    clearTimeout(forceTimer);
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);