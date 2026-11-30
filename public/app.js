import { filteredFilaments, materialSuggestions, materialTypes, printerLabel, selectedPrinterId, temperatures } from './model.js';

const $ = selector => document.querySelector(selector);
const list = $('#filament-list');
const workspace = $('#printer-workspace');
const printerPicker = $('#printer-picker');
const editDialog = $('#edit-dialog');
const form = $('#edit-form');
const fields = $('#form-fields');
const formError = $('#form-error');
const saveButton = $('#save-dialog');
let state = { revision: 0, filaments: [], printers: [], toolheads: [] };
let loaded = false;
let busy = false;
let selected = '';
let formRevision = 0;
let formDirty = false;
let formConflict = false;
let submitForm = null;
let activeDrag = null;
let refreshing = null;
let noticeTimer;
let noticeHideTimer;

function notice(message, type = '') {
  const element = $('#notice');
  clearTimeout(noticeTimer);
  clearTimeout(noticeHideTimer);
  element.textContent = message;
  element.className = type;
  element.hidden = false;
  noticeTimer = setTimeout(() => {
    element.classList.add('dismissing');
    noticeHideTimer = setTimeout(() => { element.hidden = true; }, 200);
  }, type === 'error' ? 8000 : type === 'warning' ? 6000 : 4000);
}

const themeToggle = $('#theme-toggle');
let theme = 'dark';
try {
  if (localStorage.getItem('filament-manager.theme') === 'light') theme = 'light';
} catch (error) {
  console.warn('Cannot read theme preference:', error);
  notice('Browser storage is unavailable. Theme choice will not be remembered.', 'warning');
}
function applyTheme() {
  document.documentElement.dataset.theme = theme;
  const label = theme === 'dark' ? 'Light mode' : 'Dark mode';
  themeToggle.setAttribute('aria-label', label);
  themeToggle.title = label;
  document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#080808' : '#f5f6f8';
}
applyTheme();
themeToggle.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  applyTheme();
  try {
    localStorage.setItem('filament-manager.theme', theme);
  } catch (error) {
    console.warn('Cannot remember theme preference:', error);
    notice('Browser storage is unavailable. Theme choice will not be remembered.', 'warning');
  }
});

const inventoryToggle = $('#inventory-toggle');
let inventoryCollapsed = false;
try {
  inventoryCollapsed = localStorage.getItem('filament-manager.inventory-collapsed') === 'true';
} catch (error) {
  console.warn('Cannot read inventory preference:', error);
  notice('Browser storage is unavailable. Inventory preference will not be remembered.', 'warning');
}
function applyInventoryState() {
  $('.layout').classList.toggle('inventory-collapsed', inventoryCollapsed);
  $('#inventory-body').hidden = inventoryCollapsed;
  inventoryToggle.setAttribute('aria-expanded', String(!inventoryCollapsed));
  const label = inventoryCollapsed ? 'Show filaments' : 'Collapse filaments';
  inventoryToggle.setAttribute('aria-label', label);
  inventoryToggle.title = label;
}
applyInventoryState();
inventoryToggle.addEventListener('click', () => {
  inventoryCollapsed = !inventoryCollapsed;
  applyInventoryState();
  try {
    localStorage.setItem('filament-manager.inventory-collapsed', String(inventoryCollapsed));
  } catch (error) {
    console.warn('Cannot remember inventory preference:', error);
    notice('Browser storage is unavailable. Inventory preference will not be remembered.', 'warning');
  }
});
$('.inventory-jump').addEventListener('click', () => {
  if (inventoryCollapsed) inventoryToggle.click();
});

function remember(value) {
  try {
    if (value) localStorage.setItem('filament-manager.printer', value);
    else localStorage.removeItem('filament-manager.printer');
  } catch (error) {
    console.warn('Cannot remember printer selection:', error);
    notice('Browser storage is unavailable. Printer selection will not be remembered.', 'warning');
  }
}

try {
  selected = localStorage.getItem('filament-manager.printer') || '';
} catch (error) {
  console.warn('Cannot read printer selection:', error);
  notice('Browser storage is unavailable. Choose a printer for this visit.', 'warning');
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, handler, className = 'quiet', mutation = true) {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', handler);
  if (mutation) {
    node.dataset.mutation = '';
    node.disabled = busy || !loaded;
  }
  return node;
}

function spool(color) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 120 110');
  svg.setAttribute('class', 'spool');
  svg.setAttribute('aria-hidden', 'true');
  const shapes = [
    ['circle', { cx: 60, cy: 51, r: 45, fill: color }],
    ...[17, 20, 23, 26, 29, 32, 35, 38, 41].map(radius =>
      ['circle', { cx: 60, cy: 51, r: radius, stroke: '#000', opacity: '.2', fill: 'none', 'stroke-width': '1.5' }]),
    ['circle', { cx: 60, cy: 51, r: 45, stroke: 'var(--spool-rim)', fill: 'none', 'stroke-width': 3 }],
    ...[0, 72, 144, 216, 288].map(angle =>
      ['path', { d: 'M58.5 37 L58 7 Q60 6 62 7 L61.5 37Z', fill: 'var(--spool-rim)', transform: `rotate(${angle} 60 51)` }]),
    ['circle', { cx: 60, cy: 51, r: 15, fill: 'var(--spool-rim)' }],
    ['circle', { cx: 60, cy: 51, r: 9, fill: 'var(--spool-hole)', stroke: '#202833', 'stroke-width': 2 }],
    ['path', { d: 'M24 27 A43 43 0 0 1 88 18', stroke: '#fff', opacity: '.15', fill: 'none', 'stroke-width': 2 }]
  ];
  for (const [tag, attributes] of shapes) {
    const shape = document.createElementNS(svg.namespaceURI, tag);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  return svg;
}

function emptyState(title, description, actionText, handler) {
  const node = element('div', null, 'empty-state');
  node.append(element('h3', title));
  if (description) node.append(element('p', description));
  if (actionText) node.append(button(actionText, handler, 'primary'));
  return node;
}

function options(select, entries, placeholder, previous = '') {
  select.replaceChildren();
  if (placeholder !== null) select.append(new Option(placeholder, ''));
  for (const entry of entries) {
    const [value, label] = Array.isArray(entry) ? entry : [entry, entry];
    select.append(new Option(label, value));
  }
  select.value = previous;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

function renderInventory() {
  for (const [key, selector, label] of [
    ['brand', '#brand-filter', 'All brands'], ['material', '#material-filter', 'All materials']
  ]) {
    const select = $(selector);
    const entries = key === 'material' ? materialTypes(state.filaments) :
      [...new Set(state.filaments.map(record => record[key]))].sort((a, b) => a.localeCompare(b));
    options(select, entries, label, select.value);
  }
  const filters = {
    search: $('#search').value, brand: $('#brand-filter').value,
    material: $('#material-filter').value, stock: $('#stock-filter').value
  };
  const records = filteredFilaments(state.filaments, filters);
  $('#inventory-count').textContent = `${records.length} of ${state.filaments.length} filaments`;
  list.replaceChildren();
  if (!state.filaments.length) {
    list.append(emptyState('No filaments'));
  } else if (!records.length) {
    list.append(emptyState('No matches'));
  }
  for (const record of records) {
    const row = element('article', null, 'filament-row');
    row.draggable = true;
    row.dataset.dragKind = 'filament';
    row.dataset.recordId = record.id;
    row.setAttribute('aria-label', `${record.material} ${record.brand}, ${record.colorName}`);
    const label = `${record.material} \u00b7 ${record.brand} \u00b7 ${record.colorName}`;
    const summary = button('', () => editFilament(record), 'filament-summary');
    summary.draggable = true;
    summary.setAttribute('aria-label', `Edit ${label}${record.inStock ? '' : ', out of stock'}`);
    summary.title = label;
    const swatch = element('span', null, 'filament-swatch');
    swatch.style.backgroundColor = record.color;
    swatch.setAttribute('aria-hidden', 'true');
    summary.append(swatch, element('span', label, 'filament-label'));
    if (!record.inStock) summary.append(element('span', 'Out', 'stock-indicator'));
    const assign = button('Assign', () => assignDialog(record.id), 'outline filament-assign');
    assign.setAttribute('aria-label', `Assign ${label}`);
    row.append(summary, assign);
    list.append(row);
  }
}

function renderPrinterPicker(printer) {
  const dropdown = element('details', null, 'printer-dropdown');
  const summary = element('summary', null, 'printer-trigger');
  const name = printer ? printerLabel(printer, state.printers) : 'Select printer';
  summary.setAttribute('aria-label', `Printer: ${name}`);
  const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  chevron.setAttribute('class', 'printer-chevron');
  chevron.setAttribute('viewBox', '0 0 24 24');
  chevron.setAttribute('aria-hidden', 'true');
  const chevronPath = document.createElementNS(chevron.namespaceURI, 'path');
  chevronPath.setAttribute('d', 'M6 9l6 6 6-6');
  chevronPath.setAttribute('fill', 'none');
  chevronPath.setAttribute('stroke', 'currentColor');
  chevronPath.setAttribute('stroke-width', '2');
  chevronPath.setAttribute('stroke-linecap', 'round');
  chevronPath.setAttribute('stroke-linejoin', 'round');
  chevron.append(chevronPath);
  summary.append(element('span', name, 'printer-trigger-name'), chevron);
  const menu = element('div', null, 'printer-menu');
  for (const record of state.printers) {
    const label = printerLabel(record, state.printers);
    const item = element('div', null, 'printer-menu-item');
    const choose = button(label, () => selectPrinter(record.id), 'printer-choice', false);
    if (record.id === selected) {
      choose.setAttribute('aria-current', 'true');
      item.classList.add('selected');
    }
    const edit = button('', () => {
      dropdown.open = false;
      editPrinter(record);
    }, 'printer-edit');
    edit.setAttribute('aria-label', `Edit ${label}`);
    edit.title = `Edit ${label}`;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', 'M4 20l4-.8L19 8.2 15.8 5 4.8 16 4 20zm10.4-13.6 3.2 3.2M4.8 16l3.2 3.2');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.8');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    edit.append(svg);
    item.append(choose, edit);
    menu.append(item);
  }
  menu.append(button('+ Add printer', () => {
    dropdown.open = false;
    editPrinter();
  }, 'printer-add'));
  dropdown.append(summary, menu);
  printerPicker.replaceChildren(dropdown);
}

function selectPrinter(id) {
  selected = id;
  renderWorkspace();
  printerPicker.querySelector('summary')?.focus();
}

function printerGraphic() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', 'M20 78V20h60v58M14 78h72M28 30h44M35 30v28h30V30M50 30v18m-8 0h16v10H42zM30 70h40');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '3');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function renderWorkspace() {
  selected = selectedPrinterId(state.printers, selected);
  remember(selected);
  workspace.replaceChildren();
  const printer = state.printers.find(record => record.id === selected);
  renderPrinterPicker(printer);
  if (!state.printers.length) {
    workspace.append(emptyState('No printers'));
    return;
  }
  if (!printer) {
    const grid = element('div', null, 'printer-grid');
    for (const record of state.printers) {
      const card = button('', () => selectPrinter(record.id), 'printer-card', false);
      card.append(printerGraphic(), element('span', printerLabel(record, state.printers)));
      grid.append(card);
    }
    workspace.append(grid);
    return;
  }
  const tools = state.toolheads.filter(tool => tool.printerId === selected);
  if (!tools.length) {
    workspace.append(emptyState('No toolheads', 'Set the toolhead count in printer settings.'));
    return;
  }
  const grid = element('div', null, 'tool-grid');
  for (const tool of tools) {
    const card = element('article', null, 'tool-card');
    card.dataset.dropTool = tool.id;
    card.setAttribute('aria-label', `Toolhead ${tool.name}`);
    const header = element('div', null, 'tool-heading');
    header.append(element('h3', tool.name));
    card.append(header);
    const filament = state.filaments.find(record => record.id === tool.filamentId);
    if (filament) {
      card.draggable = true;
      card.dataset.dragKind = 'tool';
      card.dataset.recordId = tool.id;
      const details = element('div', null, 'loaded-info');
      const main = element('div', null, 'loaded-main');
      const description = element('div', null, 'loaded-details');
      const badges = element('div', null, 'material-row');
      badges.append(element('span', filament.material, 'badge'));
      if (!filament.inStock) badges.append(element('span', 'Out of stock', 'stock-indicator'));
      description.append(element('h3', filament.colorName), element('p', filament.brand, 'filament-subtitle'), badges);
      const tempGrid = element('div', null, 'temperature-grid');
      const temp = temperatures(filament);
      for (const [label, value] of [['Nozzle', temp.nozzle], ['Bed', temp.bed || 'Not specified']]) {
        const column = element('div');
        column.append(element('span', label), element('strong', value));
        tempGrid.append(column);
      }
      main.append(spool(filament.color), description);
      details.append(main, tempGrid);
      if (filament.notes) details.append(element('p', filament.notes, 'notes'));
      const footer = element('div', null, 'tool-footer');
      footer.append(button('Change', () => assignDialog(null, tool.id), 'outline'));
      if (tools.length > 1) footer.append(button('Move', () => moveDialog(tool), 'outline'));
      footer.append(button('Unload', () => unload(tool.id), 'outline'));
      details.append(footer);
      card.append(details);
    } else {
      const empty = element('div', null, 'empty-tool');
      const load = button('Load filament', () => assignDialog(null, tool.id), 'load-tool');
      load.setAttribute('aria-label', `Load filament on ${tool.name}`);
      empty.append(load);
      card.append(empty);
    }
    grid.append(card);
  }
  workspace.append(grid);
}

function render() {
  renderInventory();
  renderWorkspace();
  setBusy(busy);
}

function setBusy(value) {
  busy = value;
  document.querySelectorAll('[data-mutation]').forEach(node => { node.disabled = busy || !loaded; });
  saveButton.disabled = busy || !loaded || formConflict;
  saveButton.textContent = busy ? 'Saving...' : saveButton.dataset.label || 'Save';
}

function acceptState(snapshot) {
  if (loaded && snapshot.revision < state.revision) return;
  state = snapshot;
  loaded = true;
  render();
}

async function readState() {
  const response = await fetch('/api/state', { cache: 'no-store' });
  if (!response.ok) {
    const result = await response.json();
    throw new Error(result.error || 'Unable to load data.');
  }
  acceptState(await response.json());
}

async function refresh() {
  if (busy) return;
  if (refreshing) return refreshing;
  refreshing = readState().catch(error => {
    notice(error.message, 'error');
  }).finally(() => { refreshing = null; });
  return refreshing;
}

async function send(path, method, payload, expectedRevision = state.revision) {
  if (busy) throw new Error('A save is already in progress.');
  setBusy(true);
  try {
    const response = await fetch(`/api/${path}`, {
      method, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, expectedRevision })
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(result.error || 'Unable to save.');
      error.status = response.status;
      if (response.status === 409) {
        try { await readState(); } catch (refreshError) {
          error.message += ` Refresh failed: ${refreshError.message}`;
        }
      }
      throw error;
    }
    acceptState(result);
    return result;
  } finally {
    setBusy(false);
  }
}

async function runMutation(path, method, payload, expectedRevision, success, warning = false) {
  try {
    await send(path, method, payload, expectedRevision);
    notice(success, warning ? 'warning' : '');
    return true;
  } catch (error) {
    notice(error.message, 'error');
    return false;
  }
}

function confirmChange(message, label = 'Confirm') {
  const dialog = $('#confirm-dialog');
  $('#confirm-message').textContent = message;
  $('#confirm-accept').textContent = label;
  return new Promise(resolve => {
    function done(confirmed) {
      dialog.close();
      $('#confirm-accept').onclick = null;
      $('#confirm-cancel').onclick = null;
      dialog.oncancel = null;
      resolve(confirmed);
    }
    $('#confirm-accept').onclick = () => done(true);
    $('#confirm-cancel').onclick = () => done(false);
    dialog.oncancel = event => { event.preventDefault(); done(false); };
    dialog.showModal();
    $('#confirm-cancel').focus();
  });
}

async function closeEditor() {
  if (busy) return;
  if (formDirty && !await confirmChange('Discard your unsaved changes?', 'Discard')) return;
  editDialog.close();
  submitForm = null;
  formDirty = false;
}

function openEditor(title, saveLabel = 'Save') {
  form.reset();
  fields.replaceChildren();
  formError.hidden = true;
  formError.textContent = '';
  $('#delete-printer').hidden = true;
  $('#delete-printer').onclick = null;
  $('#dialog-title').textContent = title;
  saveButton.dataset.label = saveLabel;
  saveButton.textContent = saveLabel;
  formRevision = state.revision;
  formDirty = false;
  formConflict = false;
  setBusy(busy);
}

function showEditor() {
  editDialog.showModal();
  fields.querySelector('input, select, textarea')?.focus();
}

function field(label, name, value = '', { type = 'text', required = true, help, max = 120 } = {}) {
  const wrapper = element('label', null, 'field');
  const title = element('span', label);
  title.id = `field-label-${name}`;
  wrapper.append(title);
  const input = element(type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') input.type = type;
  input.name = name;
  input.setAttribute('aria-labelledby', title.id);
  input.value = value ?? '';
  input.required = required;
  if (type === 'number') {
    input.min = '0';
    input.step = 'any';
  } else input.maxLength = max;
  wrapper.append(input);
  if (help) {
    const description = element('small', help);
    description.id = `field-help-${name}`;
    input.setAttribute('aria-describedby', description.id);
    wrapper.append(description);
  }
  return wrapper;
}

function selectField(label, name, entries, previous = '', placeholder = 'Choose...') {
  const wrapper = element('label', null, 'field');
  const title = element('span', label);
  title.id = `field-label-${name}`;
  wrapper.append(title);
  const select = element('select');
  select.name = name;
  select.setAttribute('aria-labelledby', title.id);
  select.required = true;
  options(select, entries, placeholder, previous);
  wrapper.append(select);
  return wrapper;
}

function row(...children) {
  const wrapper = element('div', null, 'field-row');
  wrapper.append(...children);
  return wrapper;
}

function materialField(value) {
  const wrapper = field('Material type', 'material', value);
  wrapper.classList.add('material-field');
  const input = wrapper.querySelector('input');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', 'material-suggestions');
  input.autocomplete = 'off';
  const listbox = element('div', null, 'material-suggestions');
  listbox.id = 'material-suggestions';
  listbox.setAttribute('role', 'listbox');
  listbox.hidden = true;
  wrapper.append(listbox);
  let matches = [];
  let active = -1;

  function close() {
    listbox.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  }
  function highlight() {
    for (const [index, option] of [...listbox.children].entries()) {
      option.setAttribute('aria-selected', String(index === active));
    }
    if (active >= 0) {
      input.setAttribute('aria-activedescendant', listbox.children[active].id);
      listbox.children[active].scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }
  function choose(index) {
    input.value = matches[index];
    input.dispatchEvent(new Event('input', { bubbles: true }));
    close();
    input.focus();
  }
  function update() {
    matches = materialSuggestions(state.filaments, input.value);
    listbox.replaceChildren();
    active = -1;
    input.removeAttribute('aria-activedescendant');
    for (const [index, material] of matches.entries()) {
      const option = element('div', material, 'material-option');
      option.id = `material-option-${index}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.addEventListener('pointerdown', event => event.preventDefault());
      option.addEventListener('click', () => choose(index));
      listbox.append(option);
    }
    listbox.hidden = matches.length === 0;
    input.setAttribute('aria-expanded', String(matches.length > 0));
  }
  input.addEventListener('input', update);
  input.addEventListener('focus', update);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !listbox.hidden) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key) && matches.length) {
      event.preventDefault();
      if (listbox.hidden) update();
      active = event.key === 'ArrowDown' ? (active + 1) % matches.length :
        (active <= 0 ? matches.length - 1 : active - 1);
      highlight();
    } else if (event.key === 'Enter' && !listbox.hidden && active >= 0) {
      event.preventDefault();
      choose(active);
    }
  });
  return wrapper;
}

function editFilament(record) {
  openEditor(record ? 'Edit filament' : 'Add filament');
  const data = record || { color: '#808080', inStock: true };
  fields.append(row(field('Brand', 'brand', data.brand), materialField(data.material)));
  fields.append(field('Color description', 'colorName', data.colorName));
  const colorLabel = element('label', null, 'field');
  colorLabel.append(element('span', 'Spool color'));
  const colorInputs = element('div', null, 'color-inputs');
  const picker = element('input');
  picker.type = 'color';
  picker.value = data.color;
  picker.setAttribute('aria-label', 'Pick spool color');
  const hex = element('input');
  hex.name = 'color';
  hex.value = data.color;
  hex.required = true;
  hex.pattern = '#[0-9a-fA-F]{6}';
  hex.maxLength = 7;
  hex.setAttribute('aria-label', 'Spool hex color');
  picker.addEventListener('input', () => { hex.value = picker.value.toUpperCase(); });
  hex.addEventListener('input', () => { if (/^#[0-9a-f]{6}$/i.test(hex.value)) picker.value = hex.value; });
  colorInputs.append(picker, hex);
  colorLabel.append(colorInputs);
  fields.append(colorLabel);
  fields.append(row(
    field('Nozzle min (\u00b0C)', 'nozzleMin', data.nozzleMin, { type: 'number' }),
    field('Nozzle max (\u00b0C)', 'nozzleMax', data.nozzleMax, { type: 'number' })
  ));
  fields.append(row(
    field('Bed min (\u00b0C, optional)', 'bedMin', data.bedMin, { type: 'number', required: false }),
    field('Bed max (\u00b0C, optional)', 'bedMax', data.bedMax, { type: 'number', required: false })
  ));
  const stock = element('label', null, 'checkbox-field');
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  checkbox.name = 'inStock';
  checkbox.checked = data.inStock;
  stock.append(checkbox, element('span', 'In stock'));
  fields.append(stock, field('Additional notes (optional)', 'notes', data.notes, { type: 'textarea', required: false, max: 4000 }));
  if (record) {
    fields.append(button('Delete filament', async () => {
      const count = state.toolheads.filter(tool => tool.filamentId === record.id).length;
      const expected = state.revision;
      if (!await confirmChange(`Delete ${record.brand} ${record.material} \u00b7 ${record.colorName}?\nThis will clear ${count} loaded assignment${count === 1 ? '' : 's'}.`, 'Delete filament')) return;
      if (await runMutation(`filaments/${record.id}`, 'DELETE', {}, expected, 'Filament deleted and loaded assignments cleared.')) {
        formDirty = false;
        editDialog.close();
      }
    }, 'text-button'));
  }
  submitForm = async values => {
    const payload = Object.fromEntries(values);
    for (const name of ['nozzleMin', 'nozzleMax', 'bedMin', 'bedMax']) {
      payload[name] = payload[name] === '' ? null : Number(payload[name]);
    }
    payload.inStock = checkbox.checked;
    await send(record ? `filaments/${record.id}` : 'filaments', record ? 'PATCH' : 'POST', payload, formRevision);
    notice(record ? 'Filament updated.' : 'Filament added.');
  };
  showEditor();
}

function editPrinter(record) {
  openEditor(record ? 'Edit printer' : 'Add printer');
  fields.append(field('Nickname (optional)', 'nickname', record?.nickname, { required: false }));
  const tools = record ? state.toolheads.filter(tool => tool.printerId === record.id) : [];
  const countField = field('Toolheads', 'toolheadCount', Math.max(1, tools.length), { type: 'number' });
  const countInput = countField.querySelector('input');
  countInput.min = '1';
  countInput.max = '100';
  countInput.step = '1';
  const printerFields = row(field('Make', 'make', record?.make), field('Model', 'model', record?.model), countField);
  printerFields.classList.add('printer-fields');
  fields.append(printerFields);
  if (record) {
    const remove = $('#delete-printer');
    remove.hidden = false;
    remove.onclick = () => deletePrinter(record);
  }
  submitForm = async values => {
    const payload = Object.fromEntries(values);
    payload.toolheadCount = Number(payload.toolheadCount);
    const currentTools = record ? state.toolheads.filter(tool => tool.printerId === record.id) : [];
    if (payload.toolheadCount < currentTools.length) {
      const removed = currentTools.slice(payload.toolheadCount);
      const loaded = removed.some(tool => tool.filamentId);
      if (!await confirmChange(`Remove ${removed.map(tool => tool.name).join(', ')}?${loaded ? '\nLoaded filaments will be unloaded.' : ''}`, 'Remove toolheads')) return false;
      payload.confirmToolheadRemoval = true;
    }
    const before = new Set(state.printers.map(printer => printer.id));
    await send(record ? `printers/${record.id}` : 'printers', record ? 'PATCH' : 'POST', payload, formRevision);
    if (!record) {
      selected = state.printers.find(printer => !before.has(printer.id)).id;
      renderWorkspace();
    }
    notice(record ? 'Printer updated.' : 'Printer added.');
  };
  showEditor();
}

function filamentDetails(filament) {
  const content = element('div', null, 'current-filament');
  if (!filament) {
    content.textContent = 'Empty';
    return content;
  }
  const swatch = element('span', null, 'current-swatch');
  swatch.style.backgroundColor = filament.color;
  swatch.setAttribute('aria-hidden', 'true');
  const details = element('div', null, 'current-details');
  const temp = temperatures(filament);
  details.append(
    element('strong', `${filament.material} \u00b7 ${filament.colorName}`),
    element('span', filament.brand),
    element('span', `Nozzle ${temp.nozzle}${temp.bed ? ` \u00b7 Bed ${temp.bed}` : ''}`)
  );
  content.append(swatch, details);
  return content;
}

function assignInventoryDialog(filament, tools) {
  openEditor('Assign filament', 'Load filament');
  const chosen = element('section', null, 'current-toolhead');
  chosen.append(element('h3', 'Filament'), filamentDetails(filament));
  if (!filament.inStock) chosen.append(element('p', 'Out of stock.', 'form-help'));
  const toolField = selectField('Toolhead', 'toolheadId',
    tools.map(tool => [tool.id, tool.name]), tools.length === 1 ? tools[0].id : '', 'Choose a toolhead...');
  const toolSelect = toolField.querySelector('select');
  const current = element('section', null, 'current-toolhead');
  current.setAttribute('aria-live', 'polite');
  function updateCurrent() {
    const tool = tools.find(record => record.id === toolSelect.value);
    current.hidden = !tool;
    current.replaceChildren();
    if (tool) {
      const loaded = state.filaments.find(record => record.id === tool.filamentId);
      current.append(element('h3', 'Current'), filamentDetails(loaded));
    }
  }
  toolSelect.addEventListener('change', updateCurrent);
  updateCurrent();
  fields.append(chosen, toolField, current);
  submitForm = async values => {
    await send('assign', 'POST', { filamentId: filament.id, toolheadId: values.get('toolheadId') }, formRevision);
    notice(filament.inStock ? 'Filament loaded.' : 'Filament loaded. Out of stock.', filament.inStock ? '' : 'warning');
  };
  showEditor();
}

function assignDialog(filamentId = null, toolheadId = null) {
  if (!state.filaments.length) {
    notice('Add a filament to your inventory first.', 'warning');
    editFilament();
    return;
  }
  if (!selected) {
    notice('Select a printer first.', 'warning');
    return;
  }
  const tools = state.toolheads.filter(tool => tool.printerId === selected);
  if (!tools.length) {
    notice('Add a toolhead in printer settings first.', 'warning');
    return;
  }
  if (filamentId) {
    const filament = state.filaments.find(record => record.id === filamentId);
    if (!filament) {
      notice('Filament not found.', 'error');
      return;
    }
    assignInventoryDialog(filament, tools);
    return;
  }
  const target = tools.find(tool => tool.id === toolheadId);
  if (!target) {
    notice('Toolhead not found.', 'error');
    return;
  }
  openEditor(`Load ${target.name}`, 'Load filament');
  const current = element('section', null, 'current-toolhead');
  current.append(element('h3', 'Current'), filamentDetails(state.filaments.find(record => record.id === target.filamentId)));
  const filamentField = selectField('Filament', 'filamentId', state.filaments.map(record =>
    [record.id, `${record.brand} \u00b7 ${record.material} \u00b7 ${record.colorName}${record.inStock ? '' : ' (out of stock)'}`]
  ));
  const helper = element('p', null, 'form-help');
  const filamentSelect = filamentField.querySelector('select');
  function updateWarning() {
    const filament = state.filaments.find(record => record.id === filamentSelect.value);
    helper.textContent = filament && !filament.inStock
      ? 'Out of stock.'
      : '';
    helper.hidden = !helper.textContent;
  }
  filamentSelect.addEventListener('change', updateWarning);
  updateWarning();
  fields.append(current, filamentField, helper);
  submitForm = async values => {
    const payload = Object.fromEntries(values);
    const filament = state.filaments.find(record => record.id === payload.filamentId);
    await send('assign', 'POST', { filamentId: payload.filamentId, toolheadId: target.id }, formRevision);
    notice(filament.inStock ? 'Filament loaded.' : 'Filament loaded. Out of stock.', filament.inStock ? '' : 'warning');
  };
  showEditor();
}

async function deletePrinter(printer) {
  const expected = state.revision;
  if (!await confirmChange(`Delete ${printerLabel(printer, state.printers)}?`, 'Delete printer')) return;
  try {
    await send(`printers/${printer.id}`, 'DELETE', {}, expected);
    formDirty = false;
    editDialog.close();
    submitForm = null;
    notice('Printer deleted.');
  } catch (error) {
    formError.textContent = error.message;
    formError.hidden = false;
  }
}

function moveDialog(source) {
  const targets = state.toolheads.filter(tool => tool.printerId === source.printerId && tool.id !== source.id);
  if (!targets.length) {
    notice('Add another toolhead to move or swap this filament.', 'warning');
    return;
  }
  openEditor(`Move or swap ${source.name}`, 'Move / swap');
  fields.append(selectField('Destination toolhead', 'targetId', targets.map(tool => {
    const filament = state.filaments.find(record => record.id === tool.filamentId);
    return [tool.id, `${tool.name} \u2014 ${filament ? `swap with ${filament.colorName}` : 'move into empty slot'}`];
  })));
  submitForm = async values => {
    await send('move', 'POST', { sourceId: source.id, targetId: values.get('targetId') }, formRevision);
    notice('Loaded filaments rearranged.');
  };
  showEditor();
}

async function unload(toolheadId, expectedRevision = state.revision) {
  await runMutation('unload', 'POST', { toolheadId }, expectedRevision, 'Toolhead unloaded.');
}

function clearFilters() {
  for (const selector of ['#search', '#brand-filter', '#material-filter', '#stock-filter']) $(selector).value = '';
  renderInventory();
}

form.addEventListener('input', () => { formDirty = true; });
form.addEventListener('change', () => { formDirty = true; });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || formConflict || !submitForm) return;
  formError.hidden = true;
  try {
    if (await submitForm(new FormData(form)) === false) return;
    formDirty = false;
    editDialog.close();
    submitForm = null;
  } catch (error) {
    if (error.status === 409) {
      formConflict = true;
      setBusy(busy);
      error.message += ' Copy any unsaved changes, then close and reopen this form before saving.';
    }
    formError.textContent = error.message;
    formError.hidden = false;
  }
});
editDialog.addEventListener('cancel', event => { event.preventDefault(); closeEditor(); });
$('#cancel-dialog').addEventListener('click', closeEditor);
$('#add-filament').addEventListener('click', () => editFilament());
$('#search').addEventListener('input', renderInventory);
for (const selector of ['#brand-filter', '#material-filter', '#stock-filter']) $(selector).addEventListener('change', renderInventory);
$('#clear-filters').addEventListener('click', clearFilters);
window.addEventListener('focus', () => refresh());
document.addEventListener('click', event => {
  const dropdown = printerPicker.querySelector('details');
  if (dropdown?.open && !dropdown.contains(event.target)) dropdown.open = false;
});
document.addEventListener('keydown', event => {
  const dropdown = printerPicker.querySelector('details');
  if (event.key === 'Escape' && dropdown?.open) {
    dropdown.open = false;
    dropdown.querySelector('summary').focus();
    event.preventDefault();
  }
});

function cleanDrag() {
  activeDrag = null;
  document.body.classList.remove('dragging-tool');
  document.querySelectorAll('.drag-over').forEach(node => node.classList.remove('drag-over'));
}
document.addEventListener('dragstart', event => {
  const source = event.target.closest('[data-drag-kind]');
  if (!source || busy || event.target.closest('button:not(.filament-summary), input, select, a')) {
    event.preventDefault();
    return;
  }
  activeDrag = { kind: source.dataset.dragKind, id: source.dataset.recordId, revision: state.revision };
  event.dataTransfer.setData('application/x-filament-manager', JSON.stringify(activeDrag));
  event.dataTransfer.effectAllowed = 'move';
  if (activeDrag.kind === 'tool') document.body.classList.add('dragging-tool');
});
function dropTarget(event) {
  if (!activeDrag || busy) return null;
  return event.target.closest('[data-drop-tool]') ||
    (activeDrag.kind === 'tool' ? event.target.closest('#inventory-drop') : null);
}
document.addEventListener('dragover', event => {
  const target = dropTarget(event);
  if (!target) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  document.querySelectorAll('.drag-over').forEach(node => { if (node !== target) node.classList.remove('drag-over'); });
  target.classList.add('drag-over');
});
document.addEventListener('dragleave', event => {
  const target = event.target.closest('.drag-over');
  if (target && (!event.relatedTarget || !target.contains(event.relatedTarget))) target.classList.remove('drag-over');
});
document.addEventListener('dragend', cleanDrag);
document.addEventListener('drop', async event => {
  const target = dropTarget(event);
  if (!target) { cleanDrag(); return; }
  event.preventDefault();
  const source = activeDrag;
  const toolheadId = target.dataset.dropTool;
  cleanDrag();
  if (!toolheadId) {
    await unload(source.id, source.revision);
  } else if (source.kind === 'tool') {
    if (source.id === toolheadId) return;
    await runMutation('move', 'POST', { sourceId: source.id, targetId: toolheadId }, source.revision, 'Loaded filaments rearranged.');
  } else {
    const filament = state.filaments.find(record => record.id === source.id);
    if (!filament) { notice('This filament no longer exists. Refresh and try again.', 'error'); return; }
    await runMutation('assign', 'POST', { filamentId: source.id, toolheadId }, source.revision,
      filament.inStock ? 'Filament loaded.' : 'Filament loaded. Out of stock.', !filament.inStock);
  }
});

setBusy(false);
await refresh();
