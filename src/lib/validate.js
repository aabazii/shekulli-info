import { CATEGORIES, ID_RE } from './categories.js';

/**
 * M4: one place that decides what a stored article may contain.
 *
 * normaliseArticle(raw, { truncate }) → { article, errors }
 *   - `article` is always a clean object containing only known fields.
 *   - `errors` lists problems that make the input unacceptable (bad id, missing or
 *     over-long title/text, bad timestamp). Admin handlers reject those with 400;
 *     scrapers pass { truncate: true } so over-long text is cut instead.
 *   - Bad URLs, unknown categories and control characters are silently cleaned.
 */

export const LIMITS = { title: 300, standfirst: 600, body: 50_000, kicker: 80, author: 120 };

// Third-party RSS source used by scrape-sport (links back to the original article are allowed)
export const RSS_SOURCE_HOSTS = ['gazetaexpress.com'];
const FB_HOSTS = ['facebook.com', 'fb.watch'];

// C0 controls except \t and \n, DEL, C1 controls, and bidi/zero-width format characters
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F​-‏‪-‮⁦-⁩﻿]/g;

export function cleanText(v) {
  return String(v).replace(/\r\n?/g, '\n').replace(CONTROL_RE, '');
}

const hostMatches = (host, allowed) => allowed.some(h => host === h || host.endsWith(`.${h}`));

/** https:// URL or same-origin /img/ path; anything else → '' */
export function cleanPhoto(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  if (/^\/img\/[A-Za-z0-9._\/-]+$/.test(s) && !s.includes('..')) return s;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' && !u.username && !u.password) return u.href;
  } catch { /* fall through */ }
  return '';
}

/** https:// URL on facebook.com / fb.watch or the RSS source; anything else → '' */
export function cleanLink(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    const host = u.hostname.toLowerCase();
    if (hostMatches(host, FB_HOSTS) || hostMatches(host, RSS_SOURCE_HOSTS)) return u.href;
  } catch { /* fall through */ }
  return '';
}

export function normaliseArticle(raw, { truncate = false } = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { article: null, errors: ['article must be an object'] };
  }

  const text = (field, { required = false } = {}) => {
    const v = raw[field];
    if (v === undefined || v === null) {
      if (required) errors.push(`${field} is required`);
      return '';
    }
    if (typeof v !== 'string') { errors.push(`${field} must be a string`); return ''; }
    let s = cleanText(v);
    if (field === 'title' || field === 'kicker' || field === 'author') s = s.replace(/\s+/g, ' ').trim();
    else s = s.trim();
    if (required && !s) errors.push(`${field} is required`);
    const max = LIMITS[field];
    if (max && s.length > max) {
      if (truncate) s = s.slice(0, max);
      else errors.push(`${field} is longer than ${max} characters`);
    }
    return s;
  };

  const id = (typeof raw.id === 'number' && Number.isSafeInteger(raw.id) && raw.id >= 0) ? String(raw.id) : raw.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) errors.push('id must match ^[A-Za-z0-9_-]{1,100}$');

  const published = typeof raw.published === 'string' && raw.published.trim() !== '' ? Number(raw.published) : raw.published;
  if (typeof published !== 'number' || !Number.isFinite(published) || published <= 0) {
    errors.push('published must be a finite timestamp in milliseconds');
  }

  const category = CATEGORIES.includes(raw.category) ? raw.category : 'Lajme';
  const fbId = typeof raw.fb_post_id === 'string' && /^[0-9_]{1,64}$/.test(raw.fb_post_id) ? raw.fb_post_id : '';

  const article = {
    id: typeof id === 'string' ? id : '',
    category,
    kicker:     text('kicker') || category.toUpperCase(),
    title:      text('title', { required: true }),
    standfirst: text('standfirst'),
    body:       text('body'),
    photo:      cleanPhoto(raw.photo),
    hasVideo:   raw.hasVideo === true,
    videoUrl:   cleanLink(raw.videoUrl),
    postUrl:    cleanLink(raw.postUrl),
    author:     text('author') || 'Shekulli.info',
    published:  Number.isFinite(published) ? Math.round(published) : 0,
  };
  if (fbId) article.fb_post_id = fbId;
  // Set when an editor saved the post; scrapers then leave its text alone
  if (Number.isFinite(raw.editedAt) && raw.editedAt > 0) article.editedAt = Math.round(raw.editedAt);

  return { article, errors };
}
