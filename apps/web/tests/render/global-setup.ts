// Vitest globalSetup for the render harness: fails fast, with the fix, when the renderer
// container is not up. Connecting launches (and closing tears down) one real browser in the
// container, so a pass here means renders can actually run.
import { chromium } from 'playwright-core';
import { htmlDesignConfig } from '../../src/lib/design-ingest/html/config';

export default async function globalSetup(): Promise<void> {
  const { rendererWsUrl } = htmlDesignConfig();
  let browser;
  try {
    browser = await chromium.connect(rendererWsUrl, { timeout: 10_000 });
  } catch (error) {
    throw new Error(
      `The renderer is not reachable at ${rendererWsUrl}. Chạy \`docker compose up -d renderer\` trước. (${(error as Error).message.split('\n')[0]})`,
    );
  }
  await browser.close();
}
