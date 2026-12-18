// Startdatei für Plesk (Phusion Passenger lädt per require, daher CommonJS).
// Der eigentliche Server ist ESM und liegt in server/src/index.js.
import('./server/src/index.js').catch((err) => {
  console.error(err);
  process.exit(1);
});
