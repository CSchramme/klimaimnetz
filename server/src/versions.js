import fs from 'node:fs';
import path from 'node:path';

// Entspricht dem Muster in index.php / versions/index.php
const NAME = /^v[0-9]+[.][0-9]+[.][0-9]+(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?$/;

const cmp = (a, b) => {
  const pa = a.slice(1).split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = b.slice(1).split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pb[i] - pa[i]; // absteigend
  return pa.length - pb.length; // Vorabversionen nach der Release
};

function isRegularFile(f) {
  try {
    const s = fs.lstatSync(f);
    return s.isFile() && s.size > 0;
  } catch {
    return false;
  }
}

export function listVersions(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => NAME.test(n))
    .filter((n) => {
      try {
        return fs.lstatSync(path.join(dir, n)).isDirectory() && isRegularFile(path.join(dir, n, 'index.html'));
      } catch {
        return false;
      }
    })
    .sort(cmp)
    .map((name) => {
      let raw = '';
      try {
        raw = fs.readFileSync(path.join(dir, name, 'changelog.txt'), 'utf8').slice(0, 65536);
      } catch {}
      const [title, ...rest] = raw.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
      return { name, title: title?.trim() || `Version ${name}`, text: rest.join('\n').trim() };
    });
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Archivseite wie versions/index.php (Stil wird aus der PHP-Datei übernommen, damit beide gleich aussehen). */
export function archivePage(dir, versions) {
  let css = '';
  try {
    css = /<style>([\s\S]*?)<\/style>/.exec(fs.readFileSync(path.join(dir, 'index.php'), 'utf8'))?.[1] ?? '';
  } catch {}
  const items = versions
    .map(
      (v, i) => `<li>
<div class="version">${esc(v.name)}${i === 0 ? '<small>Neueste Version</small>' : ''}</div>
<div><h2>${esc(v.title)}</h2>${v.text ? `<p>${esc(v.text)}</p>` : ''}</div>
<a href="./${encodeURIComponent(v.name)}/index.html" aria-label="Version ${esc(v.name)} öffnen">Öffnen ↗</a>
</li>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Versionen · Klima im Netz</title><style>${css}</style></head>
<body><main>
<header><b>klimaimnetz.de</b><h1>Versionsverlauf</h1></header>
<p><a style="display:inline-block;margin-top:12px" href="../">Zur aktuellen Website ↗</a></p>
${versions.length ? `<ol>\n${items}\n</ol>` : '<p>Noch keine Versionen vorhanden.</p>'}
</main></body></html>`;
}
