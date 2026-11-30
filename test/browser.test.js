import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

function sampleState() {
  const filament = {
    id: 'f1', brand: 'Maker', material: 'PLA', colorName: 'Blue', color: '#237ABC',
    nozzleMin: 190, nozzleMax: 220, bedMin: 50, bedMax: 60, notes: 'Original', inStock: false
  };
  return {
    revision: 1, filaments: [filament],
    printers: [{ id: 'p1', make: 'Example', model: 'Printer', nickname: null }],
    toolheads: [
      { id: 't1', printerId: 'p1', name: 'T1', filamentId: 'f1' },
      { id: 't2', printerId: 'p1', name: 'T2', filamentId: null }
    ]
  };
}

async function mockPage(t, viewport = { width: 1400, height: 900 }) {
  const context = await browser.newContext({ viewport });
  t.after(() => context.close());
  const page = await context.newPage();
  const mock = { state: sampleState(), writes: 0, conflict: false, fail: false };
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== 'http://filamentool.test') return route.abort();
    if (url.pathname === '/api/state') return route.fulfill({ json: mock.state });
    if (url.pathname.startsWith('/api/')) {
      mock.writes++;
      if (mock.fail) return route.fulfill({ status: 500, json: { error: 'Unable to save.' } });
      if (mock.conflict) {
        mock.state.revision++;
        mock.state.filaments[0].notes = 'Updated elsewhere';
        mock.conflict = false;
        return route.fulfill({ status: 409, json: { error: 'Data changed on another device or tab.' } });
      }
      if (url.pathname === '/api/assign') {
        const data = request.postDataJSON();
        mock.state.toolheads.find(tool => tool.id === data.toolheadId).filamentId = data.filamentId;
        mock.state.revision++;
        return route.fulfill({ json: mock.state });
      }
      return route.fulfill({ status: 404, json: { error: 'Unexpected request' } });
    }
    const files = {
      '/': ['index.html', 'text/html'],
      '/app.js': ['app.js', 'text/javascript'],
      '/model.js': ['model.js', 'text/javascript'],
      '/styles.css': ['styles.css', 'text/css'],
      '/icon.svg': ['icon.svg', 'image/svg+xml']
    };
    const file = files[url.pathname];
    if (!file) return route.abort();
    return route.fulfill({ contentType: file[1], body: await readFile(new URL(`../public/${file[0]}`, import.meta.url)) });
  });
  await page.goto('http://filamentool.test/');
  await page.getByRole('button', { name: /Edit PLA/ }).waitFor();
  return { page, mock };
}

test('conflicted forms retain edits but cannot overwrite refreshed data', async t => {
  const { page, mock } = await mockPage(t);
  mock.conflict = true;
  await page.getByRole('button', { name: /Edit PLA/ }).click();
  await page.getByLabel('Additional notes (optional)').fill('My unsaved edit');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('alert').getByText(/close and reopen/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).isDisabled(), true);
  assert.equal(await page.getByLabel('Additional notes (optional)').inputValue(), 'My unsaved edit');
  await page.locator('#edit-form').evaluate(form => form.requestSubmit());
  assert.equal(mock.writes, 1);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.getByRole('button', { name: /Edit PLA/ }).click();
  assert.equal(await page.getByLabel('Additional notes (optional)').inputValue(), 'Updated elsewhere');
  assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).isEnabled(), true);
});

test('mobile jump opens inventory and out-of-stock status remains visible', async t => {
  const { page } = await mockPage(t, { width: 390, height: 844 });
  assert.equal(await page.locator('.filament-summary .stock-indicator').textContent(), 'Out');
  assert.equal(await page.locator('.tool-card .stock-indicator').textContent(), 'Out of stock');
  await page.getByRole('button', { name: 'Collapse filaments' }).click();
  await page.getByRole('link', { name: 'Filaments', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Collapse filaments' }).getAttribute('aria-expanded'), 'true');
  assert.equal(await page.locator('#inventory-body').isVisible(), true);
});

test('dragging an inventory filament loads an empty toolhead', async t => {
  const { page, mock } = await mockPage(t);
  await page.locator('.filament-row').dragTo(page.locator('[data-drop-tool="t2"]'));
  await page.locator('[data-drop-tool="t2"] .loaded-info').waitFor();
  assert.equal(mock.state.toolheads[1].filamentId, 'f1');
  assert.equal(mock.writes, 1);
});

test('inventory assignment shows the target and loads the selected filament', async t => {
  const { page, mock } = await mockPage(t);
  await page.locator('.filament-assign').click();
  await page.locator('select[name="toolheadId"]').selectOption('t2');
  assert.equal(await page.locator('.current-toolhead').last().textContent(), 'CurrentEmpty');
  await page.getByRole('button', { name: 'Load filament', exact: true }).click();
  await page.locator('[data-drop-tool="t2"] .loaded-info').waitFor();
  assert.equal(mock.state.toolheads[1].filamentId, 'f1');
  assert.equal(mock.writes, 1);
});

test('notifications overlay the page and dismiss without hiding newer messages', async t => {
  const { page } = await mockPage(t);
  await page.clock.install();
  await page.locator('.filament-row').dragTo(page.locator('[data-drop-tool="t2"]'));
  const notice = page.locator('#notice');
  await notice.getByText('Filament loaded. Out of stock.').waitFor();
  assert.equal(await notice.evaluate(node => getComputedStyle(node).position), 'fixed');
  const desktopNotice = await notice.boundingBox();
  assert.equal(desktopNotice.y, 92);
  assert.equal(desktopNotice.x + desktopNotice.width, 1376);
  await page.clock.fastForward(5900);
  assert.equal(await notice.isVisible(), true);
  const previousCard = await page.locator('[data-drop-tool="t2"]').elementHandle();
  await page.locator('.filament-row').dragTo(page.locator('[data-drop-tool="t2"]'));
  await previousCard.waitForElementState('hidden');
  await page.clock.runFor(500);
  assert.equal(await notice.isVisible(), true);
  await page.clock.runFor(5700);
  assert.equal(await notice.isHidden(), true);
});

test('mobile notifications span the screen below the header', async t => {
  const { page } = await mockPage(t, { width: 390, height: 844 });
  await page.locator('.filament-row').dragTo(page.locator('[data-drop-tool="t2"]'));
  const notice = page.locator('#notice');
  await notice.getByText('Filament loaded. Out of stock.').waitFor();
  const bounds = await notice.boundingBox();
  assert.equal(bounds.x, 18);
  assert.equal(bounds.y, 88);
  assert.equal(bounds.width, 354);
});

test('success and error notifications dismiss after their respective delays', async t => {
  const { page, mock } = await mockPage(t);
  mock.state.filaments[0].inStock = true;
  await page.reload();
  await page.getByRole('button', { name: /Edit PLA/ }).waitFor();
  await page.clock.install();
  await page.locator('.filament-row').dragTo(page.locator('[data-drop-tool="t2"]'));
  const notice = page.locator('#notice');
  await notice.getByText('Filament loaded.', { exact: true }).waitFor();
  await page.clock.runFor(4200);
  assert.equal(await notice.isHidden(), true);
  mock.fail = true;
  await page.locator('.filament-row').dragTo(page.locator('[data-drop-tool="t2"]'));
  await notice.getByText('Unable to save.').waitFor();
  await page.clock.runFor(7999);
  assert.equal(await notice.isVisible(), true);
  await page.clock.runFor(201);
  assert.equal(await notice.isHidden(), true);
});
