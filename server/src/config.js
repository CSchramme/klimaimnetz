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
    // Relative Pfade gelten ab dem Projektordner (SITE_ROOT), so braucht man keinen absoluten Serverpfad.
    dbFile: env.DB_FILE ? path.resolve(root, env.DB_FILE) : path.join(here, '..', 'data', 'klimaimnetz.db'),
    // Hauptschlüssel der Verwaltung (mind. 12 Zeichen). Ohne ihn ist /admin/ abgeschaltet.
    // Gleichzeitig nötig, um neue Lehrkräfte-Schlüssel anzulegen, wenn er gesetzt ist.
    adminToken: env.ADMIN_TOKEN || '',
    // Nur hinter einem Reverse-Proxy (nginx/Apache) auf "1" setzen.
    trustProxy: env.TRUST_PROXY === '1',
    // Öffentliche Adresse für Links in E-Mails, z. B. https://klimaimnetz.de
    baseUrl: (env.BASE_URL || `http://localhost:${Number(env.PORT) || 3000}`).replace(/\/+$/, ''),
    // E-Mail-Versand (SMTP). Ohne SMTP_HOST werden E-Mails nur ins Serverlog geschrieben.
    smtp: {
      host: env.SMTP_HOST || '',
      port: Number(env.SMTP_PORT) || (env.SMTP_SECURE === '1' ? 465 : 587),
      secure: env.SMTP_SECURE === '1', // true = TLS von Anfang an (Port 465); sonst STARTTLS wenn angeboten
      user: env.SMTP_USER || '',
      pass: env.SMTP_PASS || '',
      from: env.MAIL_FROM || 'klimaimnetz.de <no-reply@klimaimnetz.de>',
    },
    // Wer eine Nachricht bekommt, wenn eine Lehrkraft auf Freischaltung wartet (kommagetrennt).
    notifyEmails: (env.ADMIN_NOTIFY_EMAIL || '').split(',').map((x) => x.trim()).filter(Boolean),
    // Nur für Tests: Rate-Limits ausschalten (RATE_LIMITS=off).
    rateLimits: env.RATE_LIMITS !== 'off',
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
