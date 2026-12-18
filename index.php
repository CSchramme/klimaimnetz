<?php
// Eigenständiger Einstieg für die zusammenhängenden HTML-Versionen.
header('Content-Type: text/html; charset=UTF-8');
header('Cache-Control: no-store, max-age=0');
$root = __DIR__ . '/versions';
$folders = is_dir($root) && is_readable($root) ? @scandir($root) : false;
$versions = array();
if (is_array($folders)) {
    foreach ($folders as $name) {
        if (!preg_match('/^v[0-9]+[.][0-9]+[.][0-9]+(?:-[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*)?$/D', $name)) {
            continue;
        }
        $dir = $root . '/' . $name;
        $file = $dir . '/index.html';
        if (!is_link($dir) && is_dir($dir) && !is_link($file) && is_file($file) && is_readable($file)) {
            $versions[] = $name;
        }
    }
}
usort($versions, function ($a, $b) {
    return version_compare(substr($b, 1), substr($a, 1));
});
foreach ($versions as $version) {
    $html = @file_get_contents($root . '/' . $version . '/index.html');
    if ($html === false || trim($html) === '') {
        continue;
    }
    header('X-Klima-Version: ' . $version);
    echo $html;
    exit;
}
http_response_code(503);
header('Retry-After: 60');
?>
<!doctype html>
<html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Klima im Netz – Website nicht verfügbar</title>
<body style="background:#faf8f1;color:#193d32;font:18px/1.5 system-ui;max-width:640px;margin:12vh auto;padding:24px">
<h1>Klima im Netz</h1>
<p><?= $folders === false ? 'Der Ordner versions ist nicht lesbar oder fehlt.' : 'Keine lesbare Version gefunden. Erwartet wird zum Beispiel versions/v0.8.0/index.html.' ?></p>
<a style="color:inherit" href="/">Erneut versuchen</a></body></html>
