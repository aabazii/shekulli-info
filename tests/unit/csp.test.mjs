import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { CSP } from '../../src/worker.js';

const PUBLIC = new URL('../../public/', import.meta.url);
const pages = readdirSync(PUBLIC).filter(f => f.endsWith('.html'));

describe('M1: CSP without inline script', () => {
  it("script-src does not allow 'unsafe-inline' or 'unsafe-eval'", () => {
    const scriptSrc = CSP.split(';').map(s => s.trim()).find(s => s.startsWith('script-src'));
    expect(scriptSrc).toBeTruthy();
    expect(scriptSrc).not.toContain('unsafe-inline');
    expect(scriptSrc).not.toContain('unsafe-eval');
  });

  for (const page of pages) {
    it(`${page} has no inline executable <script> blocks or on*= handlers`, () => {
      const html = readFileSync(new URL(page, PUBLIC), 'utf8');
      // every <script> must have src=, or be a JSON-LD data block (not executed)
      const scripts = html.match(/<script\b[^>]*>/gi) || [];
      for (const tag of scripts) {
        expect(/\bsrc=/.test(tag) || /type="application\/ld\+json"/.test(tag), tag).toBe(true);
      }
      expect(html).not.toMatch(/\son[a-z]+\s*=\s*["']/i);
    });
  }

  it('page scripts do not build inline on*= handlers into markup', () => {
    const dir = new URL('js/', PUBLIC);
    for (const f of [...readdirSync(dir).map(f => new URL(f, dir)), new URL('articles.js', PUBLIC), new URL('ui.js', PUBLIC)]) {
      expect(readFileSync(f, 'utf8'), String(f)).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=\s*["']/i);
    }
  });
});
