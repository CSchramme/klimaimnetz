import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export function loadConfig(env = process.env) {
  const root = path.resolve(env.SITE_ROOT || path.join(here, '..', '..'));
  return {
    port: Number(env.PORT) || 3000,
    host: env.HOST || '127.0.0.1',
    // Projektwurzel mit versions/ (altes Versionssystem bleibt unverändert)
    siteRoot: root,
    versionsDir: path.join(root, 'versions'),
    publicDir: path.resolve(here, '..', 'public'),
    dbFile: env.DB_FILE || path.join(here, '..', 'data', 'klimaimnetz.db'),
    // Hauptschlüssel der Verwaltung (mind. 12 Zeichen). Ohne ihn ist /admin/ abgeschaltet.
    // Gleichzeitig nötig, um neue Lehrkräfte-Schlüssel anzulegen, wenn er gesetzt ist.
    adminToken: env.ADMIN_TOKEN || '',
    // Nur hinter einem Reverse-Proxy (nginx/Apache) auf "1" setzen.
    trustProxy: env.TRUST_PROXY === '1',
    // Antworten werden nach so vielen Tagen automatisch gelöscht (0 = nie).
    retentionDays: Number(env.RETENTION_DAYS ?? 365),
  };
}

// Beispielwerte aus dem CO₂-Rechner der Website (g CO₂ pro Stunde).
// Keine wissenschaftlich belegten Emissionsfaktoren.
export const FACTORS = { streaming: 60, scrolling: 15, videocalls: 40 };
export const CATEGORIES = Object.keys(FACTORS);
export const MAX_MINUTES = 720;
export const MAX_OWNERS = 3; // Zugänge für Inhaber
