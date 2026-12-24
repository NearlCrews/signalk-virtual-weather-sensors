import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const repositoryRoot = resolve(import.meta.dirname, '..');
const outputDirectory = resolve(repositoryRoot, 'assets/screenshots');
const baseUrl = 'http://127.0.0.1:4176';
const vite = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--config', 'fixtures/browser/vite.config.ts'],
  { cwd: repositoryRoot, stdio: 'ignore' }
);

async function waitForServer() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (vite.exitCode !== null) throw new Error(`Screenshot fixture exited with ${vite.exitCode}.`);
    try {
      const response = await fetch(baseUrl, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // The fixture is still starting.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error('Screenshot fixture did not start within 30 seconds.');
}

try {
  await waitForServer();
  const configuredChromium = process.env.CHROMIUM_PATH;
  const systemChromium = existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined;
  const executablePath = configuredChromium ?? systemChromium;
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${baseUrl}/?screenshot`, { waitUntil: 'networkidle' });
    await page.locator('[data-snui-root]').waitFor();
    await page.getByText('Running', { exact: true }).waitFor();

    await page.screenshot({
      animations: 'disabled',
      path: resolve(outputDirectory, '00-admin-hero.png'),
    });

    // The App Store asks for 1280 by 800. The remaining shots leave out the
    // Admin navigation, so the panel gets the whole width.
    await page.locator('.sidebar, .plugin-list').evaluateAll((elements) => {
      for (const element of elements) element.style.display = 'none';
    });
    await page.locator('.config-column').evaluate((element) => {
      element.style.flex = '1 1 auto';
      element.style.maxWidth = '1120px';
      element.style.marginInline = 'auto';
    });
    await page.addStyleTag({
      content: `
        .snui-action-bar--viewport-docked {
          position: relative !important;
          inset: auto !important;
          width: auto !important;
        }
        .snui-action-bar__viewport-anchor--docked {
          block-size: auto !important;
        }
      `,
    });
    const panel = page.locator('[data-snui-root]');
    const captureFrom = async (target, name) => {
      await target.evaluate((element) => {
        element.style.scrollMarginBlockStart = '16px';
        element.scrollIntoView({ block: 'start' });
      });
      await page.mouse.move(0, 0);
      await page.waitForTimeout(250);
      await page.screenshot({
        animations: 'disabled',
        caret: 'hide',
        path: resolve(outputDirectory, name),
      });
    };
    await captureFrom(panel, 'config-panel-status.png');

    const notifications = page.getByRole('button', { name: /Severe-weather notifications/ });
    await notifications.click();
    await captureFrom(notifications, 'config-panel-notifications.png');

    await notifications.click();
    await page.getByRole('radio', { name: 'Night' }).click();
    await page.locator('[data-snui-root][data-snui-theme="night"]').waitFor();
    await captureFrom(panel, 'config-panel-night.png');
  } finally {
    await browser.close();
  }
} finally {
  vite.kill('SIGTERM');
}

console.log('Updated configuration-panel screenshots in assets/screenshots.');
