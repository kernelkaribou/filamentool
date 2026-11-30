import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { materialKey } from '../public/model.js';
import * as validate from './validation.js';

export function openStore(filename) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new Database(filename);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_meta (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      schema_version INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO app_meta VALUES (1, 1, 0);
    CREATE TABLE IF NOT EXISTS filaments (
      id TEXT PRIMARY KEY, brand TEXT NOT NULL, material TEXT NOT NULL,
      colorName TEXT NOT NULL, color TEXT NOT NULL,
      nozzleMin REAL NOT NULL CHECK (nozzleMin >= 0),
      nozzleMax REAL NOT NULL CHECK (nozzleMax >= nozzleMin),
      bedMin REAL, bedMax REAL, notes TEXT NOT NULL,
      inStock INTEGER NOT NULL CHECK (inStock IN (0, 1)),
      CHECK ((bedMin IS NULL AND bedMax IS NULL) OR
        (bedMin IS NOT NULL AND bedMax IS NOT NULL AND bedMin >= 0 AND bedMax >= bedMin))
    );
    CREATE TABLE IF NOT EXISTS printers (
      id TEXT PRIMARY KEY, make TEXT NOT NULL, model TEXT NOT NULL, nickname TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS printer_nickname ON printers (lower(nickname));
    CREATE TABLE IF NOT EXISTS toolheads (
      id TEXT PRIMARY KEY,
      printerId TEXT NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
      name TEXT NOT NULL, position INTEGER NOT NULL CHECK (position >= 0),
      filamentId TEXT REFERENCES filaments(id) ON DELETE SET NULL,
      UNIQUE (printerId, position)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS toolhead_name ON toolheads (printerId, lower(name));
  `);
  if (db.prepare('SELECT schema_version FROM app_meta').get().schema_version !== 1) {
    db.close();
    throw new Error('Unsupported database schema version.');
  }
  const query = sql => db.prepare(sql);
  const insertFilament = query(`INSERT INTO filaments VALUES
    (@id, @brand, @material, @colorName, @color, @nozzleMin, @nozzleMax, @bedMin, @bedMax, @notes, @inStock)`);
  const insertPrinter = query('INSERT INTO printers VALUES (@id, @make, @model, @nickname)');
  const insertTool = query('INSERT INTO toolheads VALUES (@id, @printerId, @name, @position, @filamentId)');
  const loadFilaments = () => query('SELECT * FROM filaments ORDER BY rowid').all()
    .map(row => ({ ...row, inStock: Boolean(row.inStock) }));
  const loadPrinters = () => query('SELECT * FROM printers ORDER BY rowid').all();
  const loadTools = () => query('SELECT * FROM toolheads ORDER BY printerId, position').all();
  const currentRevision = () => query('SELECT revision FROM app_meta WHERE singleton = 1').get().revision;
  const readState = () => ({
    revision: currentRevision(), filaments: loadFilaments(), printers: loadPrinters(), toolheads: loadTools()
  });
  const state = db.transaction(readState);
  function get(table, value) {
    const record = query(`SELECT * FROM ${table} WHERE id = ?`).get(validate.id(value));
    if (!record) throw new validate.AppError('This record no longer exists. Reload the page and try again.', 404);
    return record;
  }
  function writeFilament(data) {
    return { ...data, inStock: Number(data.inStock) };
  }
  function materialName(name, excludedId = null) {
    return loadFilaments().find(record =>
      record.id !== excludedId && materialKey(record.material) === materialKey(name))?.material || name;
  }
  function resizeToolheads(printerId, count, confirmRemoval) {
    const tools = loadTools().filter(tool => tool.printerId === printerId);
    if (count < tools.length) {
      if (confirmRemoval !== true) throw new validate.AppError('Confirm removing toolheads.');
      const remove = query('DELETE FROM toolheads WHERE id = ?');
      for (const tool of tools.slice(count)) remove.run(tool.id);
    } else {
      const names = new Set(tools.map(tool => tool.name.toLowerCase()));
      let nextName = 1;
      let position = tools.length ? Math.max(...tools.map(tool => tool.position)) + 1 : 0;
      for (let i = tools.length; i < count; i++) {
        while (names.has(`t${nextName}`)) nextName++;
        const name = `T${nextName++}`;
        names.add(name.toLowerCase());
        insertTool.run({ id: randomUUID(), printerId, name, position: position++, filamentId: null });
      }
    }
  }
  const mutation = db.transaction((action, payload, expectedRevision) => {
    if (validate.revision(expectedRevision) !== currentRevision()) {
      throw new validate.AppError('Data changed on another device or tab. Review the refreshed data and try again.', 409);
    }
    const data = validate.object(payload);
    switch (action) {
      case 'filament.create': {
        const record = validate.filament(data);
        record.material = materialName(record.material);
        insertFilament.run(writeFilament({ id: randomUUID(), ...record }));
        break;
      }
      case 'filament.update': {
        const old = get('filaments', data.id);
        const record = validate.filament(data);
        record.material = materialName(record.material, old.id);
        query(`UPDATE filaments SET brand=@brand, material=@material, colorName=@colorName,
          color=@color, nozzleMin=@nozzleMin, nozzleMax=@nozzleMax, bedMin=@bedMin,
          bedMax=@bedMax, notes=@notes, inStock=@inStock WHERE id=@id`)
          .run(writeFilament({ id: old.id, ...record }));
        break;
      }
      case 'filament.delete':
        query('DELETE FROM filaments WHERE id = ?').run(get('filaments', data.id).id);
        break;
      case 'printer.create': {
        const record = { id: randomUUID(), ...validate.printer(data) };
        const count = validate.toolheadCount(data.toolheadCount === undefined ? 1 : data.toolheadCount);
        validate.uniqueName(loadPrinters(), record.nickname, 'nickname');
        insertPrinter.run(record);
        resizeToolheads(record.id, count);
        break;
      }
      case 'printer.update': {
        const old = get('printers', data.id);
        const record = { id: old.id, ...validate.printer(data) };
        const count = data.toolheadCount === undefined ? null : validate.toolheadCount(data.toolheadCount);
        validate.uniqueName(loadPrinters(), record.nickname, 'nickname', old.id);
        query('UPDATE printers SET make=@make, model=@model, nickname=@nickname WHERE id=@id').run(record);
        if (count !== null) resizeToolheads(old.id, count, data.confirmToolheadRemoval);
        break;
      }
      case 'printer.delete':
        query('DELETE FROM printers WHERE id = ?').run(get('printers', data.id).id);
        break;
      case 'toolhead.create': {
        const parent = get('printers', data.printerId);
        const siblings = loadTools().filter(tool => tool.printerId === parent.id);
        validate.toolheadCount(siblings.length + 1);
        const record = validate.toolhead(data);
        validate.uniqueName(siblings, record.name, 'name');
        insertTool.run({
          id: randomUUID(), printerId: parent.id, ...record,
          position: siblings.length ? Math.max(...siblings.map(tool => tool.position)) + 1 : 0,
          filamentId: null
        });
        break;
      }
      case 'toolhead.update': {
        const old = get('toolheads', data.id);
        const record = validate.toolhead(data);
        validate.uniqueName(loadTools().filter(tool => tool.printerId === old.printerId), record.name, 'name', old.id);
        query('UPDATE toolheads SET name=? WHERE id=?').run(record.name, old.id);
        break;
      }
      case 'toolhead.delete':
        query('DELETE FROM toolheads WHERE id=?').run(get('toolheads', data.id).id);
        break;
      case 'assign': {
        const tool = get('toolheads', data.toolheadId);
        const filament = get('filaments', data.filamentId);
        query('UPDATE toolheads SET filamentId=? WHERE id=?').run(filament.id, tool.id);
        break;
      }
      case 'unload':
        query('UPDATE toolheads SET filamentId=NULL WHERE id=?').run(get('toolheads', data.toolheadId).id);
        break;
      case 'move': {
        const source = get('toolheads', data.sourceId);
        const target = get('toolheads', data.targetId);
        if (source.id === target.id) return readState();
        if (source.printerId !== target.printerId) throw new validate.AppError('Drag moves must stay within one printer.');
        if (!source.filamentId) throw new validate.AppError('The source toolhead is empty.');
        const update = query('UPDATE toolheads SET filamentId=? WHERE id=?');
        update.run(target.filamentId, source.id);
        update.run(source.filamentId, target.id);
        break;
      }
      default: throw new validate.AppError('Unknown action.', 404);
    }
    query('UPDATE app_meta SET revision = revision + 1 WHERE singleton = 1').run();
    return readState();
  });
  return {
    state,
    mutate: (action, payload, expectedRevision) => mutation.immediate(action, payload, expectedRevision),
    close: () => db.close()
  };
}
