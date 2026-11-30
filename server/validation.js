export class AppError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function object(value, label = 'Data') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(`${label} must be an object.`);
  }
  return value;
}

function text(value, label, max = 120, optional = false) {
  if (optional && (value === undefined || value === null)) return '';
  if (typeof value !== 'string') throw new AppError(`${label} must be text.`);
  const result = value.trim();
  if (!optional && !result) throw new AppError(`${label} is required.`);
  if (result.length > max) throw new AppError(`${label} must be ${max} characters or fewer.`);
  return result;
}

export function id(value) {
  if (typeof value !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new AppError('Invalid record ID.');
  }
  return value.toLowerCase();
}

export function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new AppError('A valid revision is required.');
  return value;
}

function temperature(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new AppError(`${label} must be a nonnegative number in Celsius.`);
  }
  return value;
}

export function filament(value) {
  const data = object(value);
  const color = text(data.color, 'Color swatch');
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new AppError('Color swatch must be a six-digit hex color.');
  if (typeof data.inStock !== 'boolean') throw new AppError('Stock status must be true or false.');
  const nozzleMin = temperature(data.nozzleMin, 'Nozzle minimum');
  const nozzleMax = temperature(data.nozzleMax, 'Nozzle maximum');
  if (nozzleMin > nozzleMax) throw new AppError('Nozzle minimum cannot exceed maximum.');
  const absent = v => v === null || v === undefined;
  let bedMin = null;
  let bedMax = null;
  if (!absent(data.bedMin) || !absent(data.bedMax)) {
    bedMin = temperature(data.bedMin, 'Bed minimum');
    bedMax = temperature(data.bedMax, 'Bed maximum');
    if (bedMin > bedMax) throw new AppError('Bed minimum cannot exceed maximum.');
  }
  return {
    brand: text(data.brand, 'Brand'),
    material: text(data.material, 'Material'),
    colorName: text(data.colorName, 'Color description'),
    color: color.toUpperCase(),
    nozzleMin, nozzleMax, bedMin, bedMax,
    notes: text(data.notes, 'Notes', 4000, true),
    inStock: data.inStock
  };
}

export function printer(value) {
  const data = object(value);
  return {
    make: text(data.make, 'Make'),
    model: text(data.model, 'Model'),
    nickname: text(data.nickname, 'Nickname', 120, true) || null
  };
}

export function toolheadCount(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) {
    throw new AppError('Toolhead count must be a whole number between 1 and 100.');
  }
  return value;
}

export function toolhead(value) {
  return { name: text(object(value).name, 'Toolhead name', 60) };
}

export function uniqueName(records, name, key, excludedId = null) {
  if (name && records.some(record =>
    record.id !== excludedId && record[key]?.toLowerCase() === name.toLowerCase())) {
    throw new AppError(`${key === 'nickname' ? 'Nickname' : 'Toolhead name'} is already in use.`);
  }
}

