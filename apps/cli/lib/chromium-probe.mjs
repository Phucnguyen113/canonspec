// Child process: starts Chromium once, exactly as the renderer does (server.mjs launchChromium:
// headless shell, same flags), and closes it. Exits 0 when it started; otherwise prints
// Playwright's error (which names missing system libraries) and exits 1.
// Usage: node chromium-probe.mjs <rendererDir>, with PLAYWRIGHT_BROWSERS_PATH set.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [rendererDir] = process.argv.slice(2);
try {
  const { launchChromium } = await import(pathToFileURL(join(rendererDir, 'server.mjs')).href);
  const browser = await launchChromium();
  await browser.close();
  process.stdout.write('chromium probe: started and closed\n');
} catch (err) {
  process.stderr.write(`chromium probe failed: ${err?.message ?? err}\n`);
  process.exitCode = 1;
}
