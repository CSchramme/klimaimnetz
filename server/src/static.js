import fs from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Liefert eine Datei unterhalb von baseDir. Verhindert Pfad-Tricks (../) und Symlinks. */
export function sendFile(res, baseDir, relPath, { head = false, headers = {}, fallbackType } = {}) {
  let rel;
  try {
    rel = decodeURIComponent(relPath);
  } catch {
    return false;
  }
  if (rel.includes('\0') || rel.split(/[\\/]/).some((p) => p === '..')) return false;
  const full = path.join(baseDir, rel);
  if (!full.startsWith(baseDir + path.sep) && full !== baseDir) return false;
  let st;
  try {
    // Jede Pfadkomponente prüfen: keine Symlinks
    let cur = baseDir;
    for (const part of path.relative(baseDir, full).split(path.sep).filter(Boolean)) {
      cur = path.join(cur, part);
      if (fs.lstatSync(cur).isSymbolicLink()) return false;
    }
    st = fs.statSync(full);
  } catch {
    return false;
  }
  if (!st.isFile()) return false;
  const base = path.basename(full);
  if (base.startsWith('.')) return false; // .htaccess u. ä. nie ausliefern
  const type = MIME[path.extname(full).toLowerCase()] || fallbackType || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'X-Content-Type-Options': 'nosniff', ...headers });
  if (head) res.end();
  else fs.createReadStream(full).pipe(res);
  return true;
}
