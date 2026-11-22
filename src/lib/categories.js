export const CATEGORIES = ['Politikë', 'Kosovë', 'Botë', 'Ekonomi', 'Sport', 'Kulturë', 'Opinion', 'Lajme'];
export const isCategory = (c) => CATEGORIES.includes(c);

export const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
export const isValidId = (id) => typeof id === 'string' && ID_RE.test(id);
