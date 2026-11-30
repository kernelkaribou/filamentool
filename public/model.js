export function materialKey(value) {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function materialTypes(records) {
  const known = new Map();
  for (const { material } of records) {
    const key = materialKey(material);
    if (key && !known.has(key)) known.set(key, material);
  }
  return [...known.values()].sort((a, b) => a.localeCompare(b));
}

export function materialSuggestions(records, query) {
  const key = materialKey(query);
  if (!key) return [];
  const words = key.split(' ');
  return materialTypes(records)
    .filter(material => words.every(word => materialKey(material).includes(word)))
    .sort((a, b) => Number(materialKey(b).startsWith(key)) - Number(materialKey(a).startsWith(key)) || a.localeCompare(b))
    .slice(0, 8);
}

export function filteredFilaments(records, { search = '', brand = '', material = '', stock = '' }) {
  const query = search.trim().toLowerCase();
  return records.filter(record =>
    (!brand || record.brand === brand) &&
    (!material || materialKey(record.material) === materialKey(material)) &&
    (!stock || record.inStock === (stock === 'in')) &&
    (!query || [record.brand, record.material, record.colorName, record.notes]
      .some(value => value.toLowerCase().includes(query))));
}

export function printerLabel(printer, printers) {
  const base = record => {
    const makeModel = `${record.make} ${record.model}`;
    return record.nickname ? `${record.nickname} (${makeModel})` : makeModel;
  };
  const label = base(printer);
  const matches = printers.filter(record => base(record).toLowerCase() === label.toLowerCase());
  if (matches.length < 2) return label;
  let length = 4;
  while (matches.some(record => record.id !== printer.id &&
    record.id.slice(0, length) === printer.id.slice(0, length))) length++;
  return `${label} \u00b7 ${printer.id.slice(0, length)}`;
}

export function selectedPrinterId(printers, previous) {
  if (printers.length === 1) return printers[0].id;
  return printers.some(printer => printer.id === previous) ? previous : '';
}

export function temperatures(filament) {
  const range = (min, max) => `${min}\u2013${max} \u00b0C`;
  return {
    nozzle: range(filament.nozzleMin, filament.nozzleMax),
    bed: filament.bedMin === null ? null : range(filament.bedMin, filament.bedMax)
  };
}
