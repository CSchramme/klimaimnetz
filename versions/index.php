<?php
// Direkt aufgerufen: Archiv. Eingebunden von index.php: aktuelle Version.
header('Content-Type: text/html; charset=UTF-8');
header('Cache-Control: no-store');
function esc($s) {
    return htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}
$root = __DIR__;
$entries = [];
$folders = is_dir($root) && is_readable($root) && !is_link($root) ? @scandir($root) : false;
foreach ($folders ?: [] as $name) {
    if (!preg_match('/^v[0-9]+[.][0-9]+[.][0-9]+(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?$/D', $name)) continue;
    $dir = $root . '/' . $name;
    $index = $dir . '/index.html';
    if (is_link($dir) || !is_dir($dir) || is_link($index) || !is_file($index) || !is_readable($index)) continue;
    if (filesize($index) === 0) continue;
    if (defined('KLIMA_LATEST')) {
        $entries[$name] = $index;
        continue;
    }
    $file = $dir . '/changelog.txt';
    $raw = '';
    if (!is_link($file) && is_file($file) && is_readable($file)) {
        $raw = (string) @file_get_contents($file, false, null, 0, 65536);
    }
    $raw = trim(preg_replace('/^\xEF\xBB\xBF/', '', $raw));
    $lines = preg_split('/\R/u', $raw, 2);
    $entries[$name] = [trim($lines[0] ?? '') ?: 'Version ' . $name, trim($lines[1] ?? '')];
}
uksort($entries, function ($a, $b) {
    return version_compare(substr($b, 1), substr($a, 1));
});
if (defined('KLIMA_LATEST')) {
    if (!$entries) {
        http_response_code(503);
        header('Retry-After: 60');
        exit('<!doctype html><html lang="de"><meta charset="utf-8"><title>Klima im Netz</title><p>Die Website ist gerade nicht verfügbar. Bitte versuche es in einer Minute erneut.</p></html>');
    }
    $latest = reset($entries);
    header('X-Klima-Version: ' . basename(dirname($latest)));
    readfile($latest);
    exit;
}
?>
<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Versionen · Klima im Netz</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#faf8f1;color:#193d32;font:16px/1.55 system-ui,sans-serif}
main{width:min(92%,920px);margin:clamp(22px,6vw,72px) auto}
header{background:#193d32;border-radius:30px;padding:clamp(24px,5vw,54px);color:#faf8f1;position:relative;overflow:hidden}
header svg{position:absolute;bottom:-1px;left:0;width:100%;height:28%;pointer-events:none}
header b{font-size:clamp(18px,3vw,24px);letter-spacing:-.05em;color:#c9ed86}
h1{font-size:clamp(35px,6.6vw,68px);letter-spacing:-.065em;line-height:1.04;margin:14px 0 42px}
ol{list-style:none;padding:0;margin:20px 0}
li{display:grid;grid-template-columns:110px 1fr auto;align-items:center;gap:22px;border:1px solid #dfe7dc;background:#fffefa;border-radius:22px;padding:26px;margin-bottom:12px;transition:transform .35s ease,border-color .35s}
li:first-child{background:#e2f2e3;border-color:#c8dfca}
li:hover{transform:translateY(-2px);border-color:#8abb92}
h2{font-size:20px;letter-spacing:-.035em;margin:0;line-height:1.25}
p{margin:7px 0 0;color:#446155;white-space:pre-line}
li>*{min-width:0;overflow-wrap:anywhere}
.version{font-size:19px;font-weight:750;letter-spacing:-.04em}
small{display:block;color:#366147;font-weight:500;letter-spacing:0;font-size:13px}
a{background:#193d32;color:white;text-decoration:none;padding:11px 20px;font-weight:650;border-radius:40px;transition:background .25s,color .25s}
a:hover,a:focus-visible{background:#c9ed86;color:#193d32}
aside{font-size:14px;color:#496556;margin:24px 8px}
@media(max-width:650px){li{grid-template-columns:1fr auto;gap:14px;padding:20px}li div:nth-child(2){grid-column:1/-1;grid-row:2}a{padding:9px 16px;font-size:15px}h2{font-size:18px}}
@media(prefers-reduced-motion:reduce){li,a{transition:none}li:hover{transform:none}}
</style></head>
<body><main>
<header><b>klimaimnetz.de</b><h1>Versionsverlauf</h1>
<svg aria-hidden="true" viewBox="0 0 900 80" preserveAspectRatio="none">
<path fill="#84c9a1" d="M0 49Q180 -10 430 44T900 9V80H0Z"/>
<path fill="#c9ed86" d="M0 68Q145 21 370 61T900 36V80H0Z"/>
</svg></header>
<p><a style="display:inline-block;margin-top:12px" href="../">Zur aktuellen Website ↗</a></p>
<?php if (!$entries): ?>
<p><?= $folders === false ? 'Der Versionsordner ist derzeit nicht lesbar.' : 'Noch keine Versionen vorhanden.' ?></p>
<?php else: ?>
<ol>
<?php $first = true; foreach ($entries as $name => $info): ?>
<li>
<div class="version"><?= esc($name) ?><?php if ($first): ?><small>Neueste Version</small><?php endif; ?></div>
<div><h2><?= esc($info[0]) ?></h2><?php if ($info[1] !== ''): ?><p><?= esc($info[1]) ?></p><?php endif; ?></div>
<a href="./<?= rawurlencode($name) ?>/index.html" aria-label="Version <?= esc($name) ?> öffnen">Öffnen ↗</a>
</li>
<?php $first = false; endforeach; ?>
</ol>
<aside>Die Versionsnummern bis v0.8.0 wurden nachträglich vergeben. Die damaligen CO₂-Rechner nutzen Beispielwerte.</aside>
<?php endif; ?>
</main></body></html>
