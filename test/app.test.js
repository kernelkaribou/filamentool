import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { openStore } from '../server/db.js';
import { createApp } from '../server/index.js';
import { filteredFilaments, materialSuggestions, materialTypes, printerLabel, selectedPrinterId } from '../public/model.js';

const filament = (extra = {}) => ({
  brand: 'Test brand', material: 'PLA', colorName: 'Ocean blue', color: '#237abc',
  nozzleMin: 190, nozzleMax: 220, bedMin: null, bedMax: null, notes: '', inStock: true, ...extra
});
const printer = (extra = {}) => ({ make: 'Voron', model: '2.4', nickname: '', ...extra });

function fixture(t) {
  const store = openStore(':memory:');
  t.after(() => store.close());
  const mutate = (action, data, revision = store.state().revision) => store.mutate(action, data, revision);
  const addFilament = extra => {
    mutate('filament.create', filament(extra));
    return store.state().filaments.at(-1).id;
  };
  const addPrinter = extra => {
    mutate('printer.create', printer(extra));
    const id = store.state().printers.at(-1).id;
    for (const tool of store.state().toolheads.filter(tool => tool.printerId === id)) {
      mutate('toolhead.delete', { id: tool.id });
    }
    return id;
  };
  const addTool = (printerId, name) => {
    mutate('toolhead.create', { printerId, name });
    return store.state().toolheads.find(tool => tool.printerId === printerId && tool.name === name).id;
  };
  return { store, mutate, addFilament, addPrinter, addTool };
}

test('starts empty and preserves normalized filament fields, including zero temperatures', t => {
  const { store, addFilament } = fixture(t);
  assert.deepEqual(store.state(), { revision: 0, filaments: [], printers: [], toolheads: [] });
  addFilament({ brand: '  Maker  ', notes: '  Useful note  ', nozzleMin: 0, bedMin: 0, bedMax: 60 });
  assert.deepEqual(store.state().filaments[0], {
    id: store.state().filaments[0].id, ...filament(),
    brand: 'Maker', notes: 'Useful note', color: '#237ABC', nozzleMin: 0, bedMin: 0, bedMax: 60
  });
});

test('requires valid filament fields and ranges without partial writes', t => {
  const { store, mutate } = fixture(t);
  for (const extra of [
    { brand: '' }, { material: ' ' }, { colorName: '' }, { color: 'red' },
    { nozzleMin: -1 }, { nozzleMax: 180 }, { nozzleMin: Infinity },
    { nozzleMax: '220' }, { bedMin: 30 }, { bedMax: 60 }, { bedMin: 70, bedMax: 60 },
    { inStock: 1 }, { notes: 'x'.repeat(4001) }
  ]) assert.throws(() => mutate('filament.create', filament(extra)));
  assert.equal(store.state().revision, 0);
  assert.equal(store.state().filaments.length, 0);
});

test('material spelling is reused without merging distinct variants', t => {
  const { store, mutate, addFilament } = fixture(t);
  addFilament({ material: 'PLA' });
  addFilament({ material: 'pla' });
  addFilament({ material: 'PLA+' });
  const silk = addFilament({ material: 'Silk PLA' });
  addFilament({ material: 'silk   pla' });
  assert.deepEqual(store.state().filaments.map(record => record.material),
    ['PLA', 'PLA', 'PLA+', 'Silk PLA', 'Silk PLA']);
  mutate('filament.update', { id: silk, ...filament({ material: 'pLa' }) });
  assert.equal(store.state().filaments.find(record => record.id === silk).material, 'PLA');
  const unique = addFilament({ material: 'petg' });
  mutate('filament.update', { id: unique, ...filament({ material: 'PETG' }) });
  assert.equal(store.state().filaments.find(record => record.id === unique).material, 'PETG');
});

test('material suggestions and filters match case without combining variants', () => {
  const records = ['PLA', 'pla', 'PLA+', 'Silk PLA', 'High Speed PLA', 'PETG']
    .map(material => filament({ material }));
  assert.equal(materialTypes(records).filter(value => value.toLowerCase() === 'pla').length, 1);
  assert.deepEqual(new Set(materialSuggestions(records, 'pla')), new Set(['PLA', 'PLA+', 'Silk PLA', 'High Speed PLA']));
  assert.deepEqual(materialSuggestions(records, 'pla silk'), ['Silk PLA']);
  assert.deepEqual(materialSuggestions(records, 'pla+'), ['PLA+']);
  assert.deepEqual(materialSuggestions(records, ''), []);
  assert.deepEqual(filteredFilaments(records, { material: 'PLA' }), records.slice(0, 2));
});

test('supports duplicate make/models, optional unique nicknames, and independent tool names', t => {
  const { store, mutate, addPrinter, addTool } = fixture(t);
  const first = addPrinter();
  const second = addPrinter();
  assert.equal(store.state().printers.length, 2);
  assert.equal(store.state().printers[0].nickname, null);
  mutate('printer.update', { id: first, ...printer({ nickname: 'Workshop' }) });
  assert.throws(() => mutate('printer.update', { id: second, ...printer({ nickname: 'workshop' }) }), /already in use/);
  assert.throws(() => addPrinter({ make: '' }), /Make is required/);
  assert.throws(() => addPrinter({ model: '' }), /Model is required/);
  addTool(first, 'T0');
  addTool(second, 'T0');
  assert.throws(() => addTool(first, 't0'), /already in use/);
  mutate('printer.update', { id: first, ...printer({ nickname: '' }) });
  assert.equal(store.state().printers[0].nickname, null);
});

test('assignment is non-consuming, permits out-of-stock types, and updates all loaded appearances', t => {
  const { store, mutate, addFilament, addPrinter, addTool } = fixture(t);
  const filamentId = addFilament({ inStock: false });
  const first = addTool(addPrinter(), 'T0');
  const second = addTool(addPrinter(), 'T0');
  mutate('assign', { toolheadId: first, filamentId });
  mutate('assign', { toolheadId: second, filamentId });
  mutate('filament.update', { id: filamentId, ...filament({ colorName: 'New blue', inStock: false }) });
  const state = store.state();
  assert.equal(state.filaments.length, 1);
  assert.equal(state.filaments[0].inStock, false);
  assert.equal(state.filaments[0].colorName, 'New blue');
  assert.ok(state.toolheads.every(tool => tool.filamentId === filamentId));
  mutate('unload', { toolheadId: first });
  assert.equal(store.state().toolheads.find(tool => tool.id === first).filamentId, null);
  assert.equal(store.state().toolheads.find(tool => tool.id === second).filamentId, filamentId);
});

test('inventory assignment replaces only destination and stock changes never unload', t => {
  const { store, mutate, addFilament, addPrinter, addTool } = fixture(t);
  const first = addFilament();
  const second = addFilament({ colorName: 'Black' });
  const tool = addTool(addPrinter(), 'T0');
  mutate('assign', { toolheadId: tool, filamentId: first });
  mutate('assign', { toolheadId: tool, filamentId: second });
  mutate('filament.update', { id: second, ...filament({ colorName: 'Black', inStock: false }) });
  assert.equal(store.state().toolheads[0].filamentId, second);
  assert.equal(store.state().filaments.length, 2);
});

test('move swaps occupied slots, moves into empty, rejects empty/cross-printer sources, and same-slot is a no-op', t => {
  const { store, mutate, addFilament, addPrinter, addTool } = fixture(t);
  const parent = addPrinter();
  const a = addTool(parent, 'T0');
  const b = addTool(parent, 'T1');
  const c = addTool(parent, 'T2');
  const f1 = addFilament();
  const f2 = addFilament({ material: 'PETG' });
  const assigned = id => store.state().toolheads.find(tool => tool.id === id).filamentId;
  mutate('assign', { toolheadId: a, filamentId: f1 });
  mutate('assign', { toolheadId: b, filamentId: f2 });
  mutate('move', { sourceId: a, targetId: b });
  assert.equal(assigned(a), f2);
  assert.equal(assigned(b), f1);
  mutate('move', { sourceId: b, targetId: c });
  assert.equal(assigned(b), null);
  assert.equal(assigned(c), f1);
  const revision = store.state().revision;
  mutate('move', { sourceId: a, targetId: a });
  assert.equal(store.state().revision, revision);
  assert.throws(() => mutate('move', { sourceId: b, targetId: a }), /source toolhead is empty/);
  const other = addTool(addPrinter(), 'T0');
  const before = store.state();
  assert.throws(() => mutate('move', { sourceId: a, targetId: other }), /one printer/);
  assert.deepEqual(store.state(), before);
});

test('filament deletion clears every reference; tool/printer deletion preserves catalog', t => {
  const { store, mutate, addFilament, addPrinter, addTool } = fixture(t);
  const f1 = addFilament();
  const f2 = addFilament();
  const p1 = addPrinter();
  const p2 = addPrinter();
  const a = addTool(p1, 'T0');
  const b = addTool(p2, 'T0');
  mutate('assign', { toolheadId: a, filamentId: f1 });
  mutate('assign', { toolheadId: b, filamentId: f1 });
  mutate('filament.delete', { id: f1 });
  assert.ok(store.state().toolheads.every(tool => tool.filamentId === null));
  mutate('assign', { toolheadId: a, filamentId: f2 });
  mutate('toolhead.delete', { id: a });
  assert.equal(store.state().filaments.length, 1);
  mutate('assign', { toolheadId: b, filamentId: f2 });
  mutate('printer.delete', { id: p2 });
  assert.equal(store.state().toolheads.length, 0);
  assert.equal(store.state().filaments.length, 1);
  assert.equal(store.state().printers.length, 1);
});

test('stale saves and deletes cannot overwrite newer data', t => {
  const { store, mutate, addPrinter } = fixture(t);
  const stale = store.state().revision;
  const printerId = addPrinter();
  const before = store.state();
  for (const [action, payload] of [
    ['printer.update', { id: printerId, ...printer({ nickname: 'Changed' }) }],
    ['printer.delete', { id: printerId }]
  ]) assert.throws(() => mutate(action, payload, stale), error => error.status === 409);
  assert.deepEqual(store.state(), before);
  assert.throws(() => store.mutate('printer.create', printer(), undefined), /revision is required/);
});

test('printer toolhead count creates T1 onward and resizes without changing retained assignments', t => {
  const { store, mutate, addFilament } = fixture(t);
  const filamentId = addFilament();
  mutate('printer.create', printer({ toolheadCount: 3 }));
  const id = store.state().printers[0].id;
  const initial = store.state().toolheads;
  assert.deepEqual(initial.map(tool => tool.name), ['T1', 'T2', 'T3']);
  mutate('assign', { toolheadId: initial[0].id, filamentId });
  mutate('assign', { toolheadId: initial[2].id, filamentId });
  mutate('printer.update', { id, ...printer({ toolheadCount: 4 }) });
  assert.deepEqual(store.state().toolheads.map(tool => tool.name), ['T1', 'T2', 'T3', 'T4']);
  assert.equal(store.state().toolheads[0].id, initial[0].id);
  assert.equal(store.state().toolheads[0].filamentId, filamentId);
  const before = store.state();
  assert.throws(() => mutate('printer.update', { id, ...printer({ model: 'Changed', toolheadCount: 1 }) }), /Confirm removing toolheads/);
  assert.deepEqual(store.state(), before);
  mutate('printer.update', { id, ...printer({ toolheadCount: 1 }), confirmToolheadRemoval: true });
  assert.equal(store.state().toolheads.length, 1);
  assert.equal(store.state().toolheads[0].id, initial[0].id);
  assert.equal(store.state().toolheads[0].filamentId, filamentId);
  assert.equal(store.state().filaments.length, 1);
  mutate('printer.update', { id, ...printer({ toolheadCount: 3 }) });
  assert.deepEqual(store.state().toolheads.map(tool => tool.name), ['T1', 'T2', 'T3']);
});

test('toolhead count validation and stale reductions leave printer data intact', t => {
  const { store, mutate } = fixture(t);
  for (const count of [0, -1, 1.5, 101, '2', null]) {
    assert.throws(() => mutate('printer.create', printer({ toolheadCount: count })), /Toolhead count/);
    assert.equal(store.state().revision, 0);
    assert.equal(store.state().printers.length, 0);
  }
  mutate('printer.create', printer({ toolheadCount: 2 }));
  const id = store.state().printers[0].id;
  const stale = store.state().revision;
  mutate('printer.update', { id, ...printer({ model: 'Updated', toolheadCount: 2 }) });
  const before = store.state();
  assert.throws(() => mutate('printer.update', { id, ...printer({ toolheadCount: 1 }), confirmToolheadRemoval: true }, stale), error => error.status === 409);
  assert.deepEqual(store.state(), before);
  assert.throws(() => mutate('printer.update', { id, ...printer({ toolheadCount: 0 }) }), /Toolhead count/);
  assert.deepEqual(store.state(), before);
});

test('individual toolhead creation cannot exceed the printer limit', t => {
  const { store, mutate } = fixture(t);
  mutate('printer.create', printer({ toolheadCount: 100 }));
  const before = store.state();
  assert.throws(() => mutate('toolhead.create', { printerId: before.printers[0].id, name: 'Extra' }), /between 1 and 100/);
  assert.deepEqual(store.state(), before);
});

test('increasing count preserves existing custom tool names and avoids collisions', t => {
  const { store, mutate } = fixture(t);
  mutate('printer.create', printer({ toolheadCount: 2 }));
  const id = store.state().printers[0].id;
  const original = store.state().toolheads;
  mutate('toolhead.update', { id: original[0].id, name: 'T3' });
  mutate('printer.update', { id, ...printer({ toolheadCount: 4 }) });
  assert.deepEqual(store.state().toolheads.map(tool => tool.name), ['T3', 'T2', 'T1', 'T4']);
  assert.equal(store.state().toolheads[0].id, original[0].id);
});

test('database persists across close/reopen and preserves deletion foreign-key behavior', () => {
  const directory = mkdtempSync(join(tmpdir(), 'filament-manager-test-'));
  const filename = join(directory, 'data.sqlite');
  let store;
  try {
    store = openStore(filename);
    store.mutate('printer.create', printer(), 0);
    const printerId = store.state().printers[0].id;
    store.mutate('toolhead.create', { printerId, name: 'T0' }, 1);
    const original = store.state();
    store.close();
    store = openStore(filename);
    assert.deepEqual(store.state(), original);
    store.mutate('printer.delete', { id: printerId }, original.revision);
    assert.equal(store.state().toolheads.length, 0);
  } finally {
    store?.close();
    rmSync(directory, { recursive: true });
  }
});

test('combined filters include Unicode search and stock independent of assignments', () => {
  const records = [
    filament({ brand: 'MÄKER', material: 'PLA', notes: 'Satin finish' }),
    filament({ brand: 'MÄKER', material: 'PETG', inStock: false }),
    filament({ brand: 'Other', material: 'PLA' })
  ];
  assert.deepEqual(filteredFilaments(records, { search: 'mäker', material: 'PLA', stock: 'in' }), [records[0]]);
  assert.deepEqual(filteredFilaments(records, { search: 'satin', brand: 'MÄKER' }), [records[0]]);
  assert.deepEqual(filteredFilaments(records, { stock: 'out' }), [records[1]]);
  assert.equal(filteredFilaments(records, { brand: 'Other', stock: 'out' }).length, 0);
});

test('printer selection and duplicate labels remain stable', () => {
  const first = { id: 'aaaa1', ...printer({ nickname: null }) };
  const second = { id: 'aaaa2', ...printer({ nickname: null }) };
  assert.equal(selectedPrinterId([], first.id), '');
  assert.equal(selectedPrinterId([first], ''), first.id);
  assert.equal(selectedPrinterId([first, second], ''), '');
  assert.equal(selectedPrinterId([first, second], second.id), second.id);
  assert.notEqual(printerLabel(first, [first, second]), printerLabel(second, [first, second]));
  assert.equal(printerLabel({ ...first, nickname: 'Workshop' }, [first, second]), 'Workshop (Voron 2.4)');
  assert.equal(printerLabel(first, [first]), 'Voron 2.4');
  const collision = { id: 'bbbb1', make: 'Workshop', model: '(Voron 2.4)', nickname: null };
  assert.notEqual(printerLabel({ ...first, nickname: 'Workshop' }, [{ ...first, nickname: 'Workshop' }, collision]),
    printerLabel(collision, [{ ...first, nickname: 'Workshop' }, collision]));
});

test('HTTP API validates JSON, revisions and request limits', async t => {
  const store = openStore(':memory:');
  const server = createApp(store).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(path, body, extra = {}) {
    return fetch(`${base}/api/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...extra },
      body: JSON.stringify(body)
    });
  }
  assert.equal((await fetch(`${base}/api/health`)).status, 200);
  assert.equal((await request('printers', { expectedRevision: 0, ...printer() }, { 'Content-Type': 'text/plain' })).status, 415);
  const valid = await request('printers', { expectedRevision: 0, ...printer() }, { Origin: base });
  assert.equal(valid.status, 200);
  assert.equal(valid.headers.get('cache-control'), 'no-store');
  assert.equal((await valid.json()).printers.length, 1);
  assert.equal((await request('printers', { expectedRevision: 0, ...printer() })).status, 409);
  assert.equal((await request('filaments', { expectedRevision: 1, ...filament({ notes: 'x'.repeat(70000) }) })).status, 413);
  const malformed = await fetch(`${base}/api/printers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(malformed.status, 400);
  assert.equal((await request('printers', { expectedRevision: 1, ...printer() }, { 'Content-Type': 'application/json; charset=invalid' })).status, 415);
  assert.equal((await fetch(`${base}/api/export`)).status, 404);
  assert.equal((await request('import', { expectedRevision: 1 })).status, 404);
  const missing = await fetch(`${base}/api/toolheads/${randomUUID()}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{"expectedRevision":1}'
  });
  assert.equal(missing.status, 404);
  const html = await fetch(base);
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await fetch(`${base}/api/nonexistent`)).status, 404);
  const preflight = await fetch(`${base}/api/printers`, {
    method: 'OPTIONS', headers: { Origin: 'https://other.example', 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type' }
  });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);
});

test('hostname and HTTPS reverse-proxy requests work without configuration', async t => {
  const store = openStore(':memory:');
  const server = createApp(store).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const port = server.address().port;
  const send = (path, method, host, origin) => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method, headers: {
      Host: host, ...(origin ? { Origin: origin } : {}), 'Content-Type': 'application/json'
    } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject);
    req.end(method === 'POST' ? JSON.stringify({ expectedRevision: 0, ...printer() }) : undefined);
  });
  assert.equal(await send('/', 'GET', 'filamentool.local:3000'), 200);
  assert.equal(await send('/api/state', 'GET', 'filamentool.local:3000'), 200);
  assert.equal(await send('/api/printers', 'POST', 'filamentool:3000', 'https://filaments.example'), 200);
  assert.equal(store.state().printers.length, 1);
});
