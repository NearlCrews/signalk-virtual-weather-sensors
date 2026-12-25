import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import {
  PACKAGE_VERSION,
  PANEL_LABEL_DEFAULTS,
  THEME_STORAGE_KEY,
  type ThemeChoice,
} from 'signalk-nearlcrews-ui';

/** The Save button. Exact, so it can never resolve to a sibling whose name starts with Save. */
const saveButton = (page: Page) =>
  page.getByRole('button', { name: PANEL_LABEL_DEFAULTS.saveActionBar.save, exact: true });

/** The AccuWeather key input, named exactly for the same reason. */
const apiKeyField = (page: Page) => page.getByRole('textbox', { name: 'API key', exact: true });

/** One theme option inside the shared theme toggle, found by its choice value. */
const themeOption = (page: Page, choice: ThemeChoice) =>
  page
    .getByRole('radiogroup', { name: PANEL_LABEL_DEFAULTS.themeToggle.label })
    .locator(`[data-snui-theme-choice="${choice}"]`);

async function expectSaveBlockedAt(page: Page, fieldName: string): Promise<void> {
  await saveButton(page).click();
  const field = page.getByRole('textbox', { name: fieldName, exact: true });
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('body')).not.toHaveAttribute('data-save-count', /\d/);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
  await expect(page.getByRole('heading', { name: 'Virtual Weather Sensors' })).toBeVisible();
});

test('loads the production remote and never saves a stale number', async ({ page }) => {
  await expect(page.locator('[data-snui-root]')).toHaveAttribute(
    'data-snui-version',
    PACKAGE_VERSION
  );
  await page.getByRole('button', { name: /Fetch and emission cadence/ }).click();

  const updateFrequency = page.getByRole('spinbutton', { name: 'Weather update frequency' });
  await updateFrequency.fill('999');
  // The message and aria-invalid wait for the edit to finish.
  await updateFrequency.press('Enter');
  await expect(updateFrequency).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Enter a whole number from 1 to 60.')).toBeVisible();

  // The shared save bar blocks Save while a field is invalid and names the
  // section holding the bad value, since an invalid draft never commits and
  // so never dirties the form on its own.
  const save = saveButton(page);
  const actionBar = page.locator('[data-snui-action-bar]');
  await expect(save).toBeDisabled();
  await expect(actionBar).toContainText(
    'Correct the invalid value under Fetch and emission cadence'
  );
  await expect(page.locator('body')).not.toHaveAttribute('data-save-count', /\d/);

  await updateFrequency.fill('45');
  await expect(updateFrequency).not.toHaveAttribute('aria-invalid');
  await save.click();
  await expect(page.locator('body')).toHaveAttribute('data-save-count', '1');
  await expect(page.locator('body')).toHaveAttribute(
    'data-saved-configuration',
    /"updateFrequency":45/
  );
  await expect(page.locator('body')).toHaveAttribute(
    'data-saved-configuration',
    /"futureFixtureSetting":\{"enabled":true\}/
  );
  await expect(page.locator('body')).toHaveAttribute(
    'data-saved-configuration',
    /"futureBand":true/
  );
  const actionStatus = page.locator('[data-snui-action-bar-status]');
  await expect(actionStatus).toBeFocused();
  await expect(save).toHaveAttribute('aria-busy', 'true');
  await expect(actionStatus).toContainText(/save requested/i);
  await expect(actionStatus).toContainText('Current plugin status is running', { timeout: 5_000 });
});

test('reports a synchronous host request failure without claiming persistence', async ({
  page,
}) => {
  await page.goto('/?save-failure');
  await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
  await page.getByRole('button', { name: /Fetch and emission cadence/ }).click();
  await page.getByRole('spinbutton', { name: 'Weather update frequency' }).fill('45');
  const save = saveButton(page);
  const actionBar = page.locator('[data-snui-action-bar]');
  const failure = page.locator('[data-snui-action-bar-status]');

  await save.click();
  await expect(page.locator('body')).toHaveAttribute('data-save-attempt-count', '1');
  await expect(page.locator('body')).not.toHaveAttribute('data-save-count', /\d/);
  // The refused request is the bar's danger outcome, so Save stays available
  // for a retry and nothing claims the host accepted it.
  await expect(failure).toContainText('Could not request the configuration save');
  await expect(save).not.toHaveAttribute('aria-busy');
  await expect(save).toBeEnabled();

  await save.click();
  await expect(page.locator('body')).toHaveAttribute('data-save-attempt-count', '2');
  await expect(page.locator('body')).toHaveAttribute('data-save-count', '1');
  await expect(failure).not.toContainText('Could not request the configuration save');
  await expect(actionBar).toContainText('Current plugin status is running', { timeout: 5_000 });
});

test('keeps an edit made during the status check dirty and visible', async ({ page }) => {
  await page.getByRole('button', { name: /Fetch and emission cadence/ }).click();
  const updateFrequency = page.getByRole('spinbutton', { name: 'Weather update frequency' });
  const save = saveButton(page);

  await updateFrequency.fill('45');
  await save.click();
  await expect(page.locator('body')).toHaveAttribute('data-save-count', '1');
  await updateFrequency.fill('46');

  // Once the status check settles, the bar must report the newer edit, not
  // the outcome of the request that preceded it.
  const actionBar = page.locator('[data-snui-action-bar]');
  await expect(save).not.toHaveAttribute('aria-busy', 'true', { timeout: 5_000 });
  await expect(actionBar).toContainText(PANEL_LABEL_DEFAULTS.saveActionBar.unsaved);
  await expect(actionBar).not.toContainText('Current plugin status');
  await expect(save).toBeEnabled();
});

test('uses Match Admin for a fresh profile without persisting an implicit choice', async ({
  page,
}) => {
  const root = page.locator('[data-snui-root]');
  const light = themeOption(page, 'light');
  const auto = themeOption(page, 'auto');

  await expect(root).not.toHaveAttribute('data-snui-theme');
  await expect(root).toHaveCSS('background-color', 'rgb(244, 246, 248)');
  await expect(auto).toBeChecked();
  await expect(auto).toHaveAttribute('tabindex', '0');
  await expect(light).not.toBeChecked();
  await expect(light).toHaveAttribute('tabindex', '-1');
  expect(
    await page.evaluate(
      (storageKey) => ({
        legacy: localStorage.getItem('svws-theme'),
        shared: localStorage.getItem(storageKey),
      }),
      THEME_STORAGE_KEY
    )
  ).toEqual({ legacy: null, shared: null });
});

test('keeps Match Admin light without a host marker and lets Match device follow the OS', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  const root = page.locator('[data-snui-root]');

  await themeOption(page, 'auto').click();
  await expect(root).not.toHaveAttribute('data-snui-theme');
  await expect(root).toHaveCSS('background-color', 'rgb(244, 246, 248)');
  await expect(root).toHaveCSS('color', 'rgb(24, 32, 44)');

  await themeOption(page, 'system').click();
  await expect(root).toHaveAttribute('data-snui-theme', 'system');
  await expect(root).toHaveCSS('background-color', 'rgb(16, 19, 28)');
  await expect(root).toHaveCSS('color', 'rgb(245, 247, 250)');

  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveCSS('background-color', 'rgb(244, 246, 248)');
  await expect(root).toHaveCSS('color', 'rgb(24, 32, 44)');
});

test('blocks a missing AccuWeather key and focuses its field', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await page.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('accuweather');
  await expectSaveBlockedAt(page, 'API key');
});

test('reveals an API key without losing its value, focus, or selection', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await page.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('accuweather');
  const apiKey = apiKeyField(page);
  await expect(apiKey).toHaveAttribute('autocapitalize', 'off');
  await expect(apiKey).toHaveAttribute('autocomplete', 'new-password');
  await expect(apiKey).toHaveAttribute('autocorrect', 'off');
  await expect(apiKey).toHaveAttribute('spellcheck', 'false');
  await apiKey.fill('test-api-key-1234567890');
  await apiKey.focus();
  await apiKey.evaluate((element) => {
    (element as HTMLInputElement).setSelectionRange(5, 12);
  });

  await page.getByRole('button', { name: /^Show/ }).click();
  await expect(apiKey).toHaveAttribute('type', 'text');
  await expect(apiKey).toHaveValue('test-api-key-1234567890');
  await expect(apiKey).toBeFocused();
  expect(
    await apiKey.evaluate((element) => {
      const input = element as HTMLInputElement;
      return [input.selectionStart, input.selectionEnd];
    })
  ).toEqual([5, 12]);

  await page.getByRole('button', { name: /^Hide/ }).click();
  await expect(apiKey).toHaveAttribute('type', 'password');
  await expect(apiKey).toBeFocused();
});

test('uses a shared relative age when status polling becomes stale', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'The Playwright clock contract is covered in Chromium.');
  await page.clock.install({ time: new Date('2026-08-12T12:00:00Z') });
  await page.goto('/?status-fails-after-first');
  await expect(page.locator('body')).toHaveAttribute('data-status-request-count', /[1-9]\d*/);

  await page.clock.fastForward(30_000);
  const age = page.getByText(/^Updated \d+ seconds ago$/);
  await expect(age).toBeVisible();

  // The long-form wording is materially longer than the compact default, so
  // check the narrowest supported viewport still renders it. A nowrap element
  // beside a flexible sibling can otherwise be squeezed to zero width and
  // disappear without failing any wider assertion.
  await page.setViewportSize({ width: 320, height: 900 });
  await expect(age).toBeVisible();
  expect((await age.boundingBox())?.width ?? 0).toBeGreaterThan(0);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  ).toBeLessThanOrEqual(0);
});

test('keeps an invalid cadence edit and its error across a collapse and reopen', async ({
  page,
}) => {
  const cadence = page.getByRole('button', { name: /Fetch and emission cadence/ });
  await cadence.click();
  const updateFrequency = page.getByRole('spinbutton', { name: 'Weather update frequency' });
  await updateFrequency.fill('999');
  // The message and aria-invalid wait for the edit to finish.
  await updateFrequency.press('Enter');
  await expect(updateFrequency).toHaveAttribute('aria-invalid', 'true');
  const save = saveButton(page);
  await expect(save).toBeDisabled();

  await cadence.click();
  await expect(save).toBeDisabled();
  await cadence.click();

  await expect(updateFrequency).toHaveValue('999');
  await expect(updateFrequency).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Enter a whole number from 1 to 60.')).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(page.locator('body')).not.toHaveAttribute('data-save-count', /\d/);
});

test('frees the API key test when its section is collapsed mid-request', async ({ page }) => {
  await page.goto('/?slow-test-key');
  await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
  const source = page.getByRole('button', { name: /Weather source/ });
  await source.click();
  await page.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('accuweather');
  await apiKeyField(page).fill('test-api-key-1234567890');

  const testKey = page.getByRole('button', { name: 'Test API key' });
  await testKey.click();
  await expect(testKey).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('body')).toHaveAttribute('data-key-test-count', '1');

  await source.click();
  await source.click();

  await expect(testKey).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.getByText('Testing key against AccuWeather...')).toHaveCount(0);
  await testKey.click();
  await expect(page.locator('body')).toHaveAttribute('data-key-test-count', '2');
});

test('blocks an invalid Open-Meteo base URL and focuses its field', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await page.getByRole('textbox', { name: 'Open-Meteo base URL' }).fill('not a URL');
  await expectSaveBlockedAt(page, 'Open-Meteo base URL');
});

// Met.no and Open-Meteo are CC BY 4.0, so the panel owes each an attribution
// wherever it is the selected source. Open-Meteo carries its own inside the
// base-URL field description; Met.no needs no field, so its note stands alone
// and nothing else would fail if it stopped rendering.
test('attributes Met.no and Open-Meteo wherever each is the selected source', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await expect(page.getByText(/Weather data by Open-Meteo\.com \(CC BY 4\.0\)/)).toBeVisible();

  await page.getByRole('combobox', { name: 'Provider', exact: true }).selectOption('met-no');
  await expect(
    page.getByText(/Norwegian Meteorological Institute \(api\.met\.no, CC BY 4\.0\)/)
  ).toBeVisible();
});

test('keeps reorder controls focusable and announces the new merge order', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await page.getByRole('combobox', { name: 'Provider mode' }).selectOption('merged');

  await expect(page.getByRole('checkbox', { name: /Open-Meteo.*primary/ })).toBeChecked();
  await expect(
    page.getByText('Excluded from fetching until an AccuWeather key is set.')
  ).toBeVisible();
  const moveDown = page.getByRole('button', { name: /Move Open-Meteo.* down/ });
  await moveDown.focus();
  await moveDown.click();
  await expect(moveDown).toBeFocused();
  await expect(page.getByRole('checkbox', { name: /Met\.no.*primary/ })).toBeChecked();
  await expect(page.getByRole('status').filter({ hasText: 'Merge order:' })).toContainText(
    /Merge order: 1 Met.no.*2 Open-Meteo/
  );
});

test('keeps focus inside the merge list when a provider changes group', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await page.getByRole('combobox', { name: 'Provider mode' }).selectOption('merged');

  // Unchecking moves the row from the included group to the excluded one.
  // Rendering the two groups as separate keyed lists made that an unmount plus
  // a mount, so the checkbox the operator just activated ceased to exist and
  // focus fell to document.body with nothing announced.
  const openMeteo = page.getByRole('checkbox', { name: /Open-Meteo/ });
  await openMeteo.focus();
  await openMeteo.uncheck();

  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName ?? 'NONE'))
    .not.toBe('BODY');
  await expect(page.getByRole('checkbox', { name: /Open-Meteo/ })).toBeFocused();
});

test('keeps a locked row focusable when the last provider locks', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await page.getByRole('combobox', { name: 'Provider mode' }).selectOption('merged');

  // Leaving one provider in the merge locks that last row: an empty list is not
  // saved as an empty merge. The lock is `aria-disabled`, not native
  // `disabled`, so the box stays in the tab order and the browser never blurs
  // the control the operator is standing on.
  await page.getByRole('checkbox', { name: /AccuWeather/ }).uncheck();
  const metNo = page.getByRole('checkbox', { name: /Met\.no/ });
  await metNo.focus();
  await metNo.uncheck();

  const openMeteo = page.getByRole('checkbox', { name: /Open-Meteo/ });
  await expect(openMeteo).toHaveAttribute('aria-disabled', 'true');
  await expect(openMeteo).toBeChecked();
  await expect(metNo).toBeFocused();

  // The locked box refuses the toggle rather than leaving the tab order, so it
  // is reached by keyboard here: Playwright's own actionability treats
  // aria-disabled as unusable and would never dispatch the press.
  await openMeteo.focus();
  await expect(openMeteo).toBeFocused();
  await page.keyboard.press(' ');
  await expect(openMeteo).toBeChecked();
  await expect(openMeteo).toBeFocused();
});

test('seeds the merge-order announcer empty on first render', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await page.getByRole('combobox', { name: 'Provider mode' }).selectOption('merged');

  // The list mounts with a complete order sentence already available, and a
  // live region whose FIRST render carries text is not reliably observed.
  const announcer = page.getByRole('status').filter({ hasText: 'Merge order:' });
  await expect(announcer).toHaveCount(0);

  await page.getByRole('button', { name: /Move Open-Meteo.* down/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Merge order:' })).toContainText(
    /Merge order: 1 Met.no/
  );
});

test('announces the API-key test through a region that already existed', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await page.getByRole('combobox', { name: 'Provider mode' }).selectOption('merged');
  await expect(page.getByRole('button', { name: 'Test API key' })).toBeVisible();

  const countRegions = (): Promise<number> =>
    page.evaluate(() => document.querySelectorAll('[aria-live]').length);
  const before = await countRegions();

  await apiKeyField(page).fill('a'.repeat(32));
  await page.getByRole('button', { name: 'Test API key' }).click();
  await expect(page.getByText(/API key/).first()).toBeVisible();

  // The region and its first message used to be created in one commit, which
  // screen readers do not reliably observe, so the result of a test that spends
  // a real AccuWeather call could go unannounced. The count must not move.
  expect(await countRegions()).toBe(before);
});

test('blocks a keyless merge when every selected provider needs a key', async ({ page }) => {
  await page.getByRole('button', { name: /Weather source/ }).click();
  await page.getByRole('combobox', { name: 'Provider mode' }).selectOption('merged');
  await page.getByRole('checkbox', { name: /Open-Meteo/ }).uncheck();
  await page.getByRole('checkbox', { name: /Met\.no/ }).uncheck();
  await expectSaveBlockedAt(page, 'API key');
});

test('ignores the retired legacy preference and supports every theme', async ({ page }) => {
  await page.evaluate((storageKey) => {
    localStorage.removeItem(storageKey);
    localStorage.setItem('svws-theme', 'night');
  }, THEME_STORAGE_KEY);
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
  await expect(page.locator('[data-snui-root]')).not.toHaveAttribute('data-snui-theme');
  await expect(themeOption(page, 'auto')).toBeChecked();
  expect(
    await page.evaluate(
      (storageKey) => ({
        legacy: localStorage.getItem('svws-theme'),
        shared: localStorage.getItem(storageKey),
      }),
      THEME_STORAGE_KEY
    )
  ).toEqual({ legacy: 'night', shared: null });

  for (const choice of ['system', 'light', 'dark', 'night'] as const) {
    await themeOption(page, choice).click();
    await expect(page.locator('[data-snui-root]')).toHaveAttribute('data-snui-theme', choice);
  }
  await themeOption(page, 'auto').click();
  await expect(page.locator('[data-snui-root]')).not.toHaveAttribute('data-snui-theme');
});

test('has no Axe findings in every theme', async ({ page, browserName, isMobile }) => {
  test.setTimeout(180_000);
  test.skip(browserName !== 'chromium' || isMobile, 'One Chromium pass covers computed colors.');
  const root = page.locator('[data-snui-root]');
  await page.addStyleTag({ content: '* { transition: none !important; }' });

  for (const choice of ['auto', 'system', 'light', 'dark', 'night'] as const) {
    await themeOption(page, choice).click();
    if (choice === 'auto') {
      await expect(root).not.toHaveAttribute('data-snui-theme');
    } else {
      await expect(root).toHaveAttribute('data-snui-theme', choice);
    }
    expect(
      (await new AxeBuilder({ page }).include('[data-snui-root]').analyze()).violations,
      `${choice} theme`
    ).toEqual([]);
  }
});

test('has no Axe findings or horizontal overflow at 320 pixels', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole('button', { name: /Weather source/ }).click();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('responds to a narrow embedded panel inside a wide host', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('.plugin-list').evaluate((element) => {
    element.style.display = 'none';
  });
  await page.locator('.config-column').evaluate((element) => {
    element.style.flex = '0 0 320px';
  });
  await page.getByRole('button', { name: /Weather source/ }).click();
  const root = page.locator('[data-snui-root]');
  const width = await root.evaluate((element) => element.clientWidth);
  expect(width).toBeGreaterThan(250);
  expect(width).toBeLessThanOrEqual(320);
  expect(
    await root.evaluate((element) => element.scrollWidth - element.clientWidth)
  ).toBeLessThanOrEqual(0);
});

test('runs inside the current Admin scroll and card contract', async ({ page }) => {
  const overflow = await page.locator('.app-body').evaluate((element) => {
    const style = getComputedStyle(element);
    return { x: style.overflowX, y: style.overflowY };
  });
  expect(overflow).toEqual({ x: 'hidden', y: 'auto' });
  await expect(page.locator('.config-column.card [data-snui-root]')).toBeVisible();
});

test('keeps the viewport action bar reachable inside the Admin overflow contract', async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 800, height: 568 });
  for (const heading of [
    /Weather source/,
    /Fetch and emission cadence/,
    /Severe-weather notifications/,
  ]) {
    await page.getByRole('button', { name: heading }).click();
  }

  const actionBar = page.locator('[data-snui-action-bar]');
  await expect(actionBar).toHaveAttribute('data-snui-sticky', 'viewport-bottom');
  await actionBar.evaluate((element) => element.scrollIntoView({ block: 'end' }));
  await page.evaluate(() => window.scrollBy(0, -160));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect(actionBar).toHaveAttribute('data-snui-docked', '');

  await expect
    .poll(async () => {
      const box = await actionBar.boundingBox();
      return box === null ? Number.POSITIVE_INFINITY : box.y + box.height;
    })
    .toBeLessThanOrEqual(569);
  const [barBox, columnBox] = await Promise.all([
    actionBar.boundingBox(),
    page.locator('.config-column').boundingBox(),
  ]);
  expect(barBox).not.toBeNull();
  expect(columnBox).not.toBeNull();
  expect(barBox?.y ?? -1).toBeGreaterThanOrEqual(55);
  expect(barBox?.x ?? 0).toBeGreaterThanOrEqual((columnBox?.x ?? 0) - 1);
  expect((barBox?.x ?? 0) + (barBox?.width ?? 0)).toBeLessThanOrEqual(
    (columnBox?.x ?? 0) + (columnBox?.width ?? 0) + 1
  );
});

test('gives every control a reachable target at the pointer size floor', async ({ page }) => {
  test.slow();
  for (const heading of [
    /Weather source/,
    /Fetch and emission cadence/,
    /Severe-weather notifications/,
  ]) {
    await page.getByRole('button', { name: heading }).click();
  }
  // Merged mode mounts the provider list and its reorder buttons, which are the
  // smallest controls in the panel.
  await page.getByRole('combobox', { name: 'Provider mode' }).selectOption('merged');
  // A key puts AccuWeather in play, which is the only thing that mounts the
  // daily-quota field. Without this the sweep silently skips a whole control:
  // the panel's conditional branches, not the viewport, are what hide controls
  // from a measurement pass.
  await apiKeyField(page).fill('sweep-api-key-1234567890');
  await expect(page.getByRole('spinbutton', { name: /Daily API call quota/ })).toBeVisible();

  const result = await page.evaluate(async () => {
    const isRendered = (el: Element): boolean => {
      const style = getComputedStyle(el);
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        el.getBoundingClientRect().height > 0
      );
    };

    // A label activates its control, so the hit target is the larger of the two
    // rather than the raw box a checkbox paints.
    const targetSize = (el: Element): { width: number; height: number } => {
      const box = el.getBoundingClientRect();
      let width = box.width;
      let height = box.height;
      const associated = el.id === '' ? null : document.querySelector(`label[for="${el.id}"]`);
      for (const activator of [el.closest('label'), associated]) {
        const rect = activator?.getBoundingClientRect();
        if (rect !== undefined && rect.width > 0 && rect.height > 0) {
          width = Math.max(width, rect.width);
          height = Math.max(height, rect.height);
        }
      }
      return { width, height };
    };

    // Size alone can pass while something covers the control, so require it to
    // be the topmost element at its own centre.
    const coveredBy = (el: Element): string | null => {
      const box = el.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (top === null) return 'nothing';
      const reaches =
        top === el ||
        el.contains(top) ||
        top.contains(el) ||
        (top.closest('label')?.contains(el) ?? false);
      return reaches ? null : top.tagName;
    };

    const root = document.querySelector('[data-snui-root]');
    if (root === null) return { floor: 0, measured: 0, undersized: [], unreachable: [] };
    // The shared tokens raise the control minimum under a coarse pointer, so
    // the floor follows the pointer the browser reports rather than a literal.
    const floor = matchMedia('(any-pointer: coarse)').matches ? 44 : 40;
    const undersized: string[] = [];
    const unreachable: string[] = [];
    let measured = 0;
    // Links inside a sentence are deliberately out of scope: their height is
    // set by the surrounding line, and the target-size rules exempt them for
    // that reason. The only one here is the AccuWeather signup link in the
    // API-key description.
    const controls = root.querySelectorAll(
      'button, input, select, textarea, [role="radio"], [role="checkbox"], [role="switch"]'
    );
    // Scroll a control to the middle, which is what a real tap causes, and keeps
    // the docked action bar from sitting over a control that is perfectly
    // reachable once the user has scrolled to it. The bar re-measures on the
    // animation frame after a scroll and returns to the flow once its anchor is
    // in view, so a probe taken in the same synchronous pass reads the bar where
    // it sat before and blames it for covering a trailing control. Two frames
    // are all a requestAnimationFrame-scheduled re-measure needs, and a scroll
    // that moved nothing moved the bar nothing either, so it waits on neither.
    const reveal = async (el: Element): Promise<void> => {
      const before = scrollY;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      if (scrollY === before) return;
      for (let frame = 0; frame < 2; frame += 1) {
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }
    };

    for (const el of [...controls].filter(isRendered)) {
      await reveal(el);
      const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName;
      measured += 1;

      const { width, height } = targetSize(el);
      if (width < floor || height < floor) {
        undersized.push(`${name}: ${Math.round(width)}x${Math.round(height)} below ${floor}`);
      }
      const covering = coveredBy(el);
      if (covering !== null) unreachable.push(`${name}: covered by ${covering}`);
    }
    return { floor, measured, undersized, unreachable };
  });

  // Pin the count, not just a lower bound: a selector regression or a control
  // that quietly stops rendering would otherwise pass by measuring almost
  // nothing. Raise this deliberately when the panel gains a control.
  expect(result.measured).toBeGreaterThanOrEqual(34);
  expect(result.undersized).toEqual([]);
  expect(result.unreachable).toEqual([]);
});

test('lets an unconfigured plugin save defaults', async ({ page }) => {
  await page.goto('/?unconfigured');
  await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
  const save = saveButton(page);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator('body')).toHaveAttribute('data-save-count', '1');
});

test('shows a compatibility message when native CSS scope is unavailable', async ({ page }) => {
  await page.goto('/?unsupported-css-scope');
  await expect(page.locator('body')).toHaveAttribute('data-fixture-ready', 'true');
  await expect(page.locator('[data-browser-compatibility-message]')).toContainText(
    PANEL_LABEL_DEFAULTS.unsupportedBrowser.title
  );
  await expect(page.locator('[data-browser-compatibility-message]')).toContainText(
    PANEL_LABEL_DEFAULTS.unsupportedBrowser.description
  );
  await expect(page.locator('[data-snui-root]')).toHaveCount(0);
  await expect(page.locator('style[data-snui-styles]')).toHaveCount(0);
});

test('shows provider health and validates fractional warning thresholds before saving', async ({
  page,
}) => {
  await expect(page.getByText('Provider health')).toBeVisible();
  await expect(page.getByText(/142 ms/)).toBeVisible();
  await expect(page.getByText(/Pressure change over 3 hours/)).toContainText('-180 Pa');
  await page.getByRole('button', { name: /Severe-weather notifications/ }).click();
  await page.getByRole('checkbox', { name: 'Enable severe-weather notifications' }).check();
  const height = page.getByRole('spinbutton', { name: 'Significant wave height' });
  await height.fill('99');
  await height.blur();
  await expect(saveButton(page)).toBeDisabled();
  await height.fill('1.5');
  await height.blur();
  await saveButton(page).click();
  await expect(page.locator('body')).toHaveAttribute(
    'data-saved-configuration',
    /"waveHeight":1.5/
  );
});
