import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';

const config = loadConfig();
const db = openDb(config.dbFile);
const { server, store } = createApp(config, db);

const purge = () => {
  store.purgeStale();
  const n = store.purgeOlderThan(config.retentionDays);
  if (n) console.log(`${n} alte Antworten gelöscht (Aufbewahrung: ${config.retentionDays} Tage).`);
};
purge();
const timer = setInterval(purge, 6 * 3600_000);
timer.unref();

server.listen(config.port, config.host, () => {
  console.log(`klimaimnetz läuft auf http://${config.host}:${config.port}  (Dashboard: /dashboard/)`);
  if (!config.adminToken) console.log('Hinweis: ADMIN_TOKEN ist nicht gesetzt, die Verwaltung unter /admin/ ist abgeschaltet.');
  if (!config.smtp.host) console.log('Hinweis: SMTP_HOST ist nicht gesetzt, E-Mails werden nur ins Log geschrieben. Bestätigungslinks kommen dann nicht an.');
  if (!process.env.BASE_URL) console.log(`Hinweis: BASE_URL ist nicht gesetzt, Links in E-Mails zeigen auf ${config.baseUrl}.`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
