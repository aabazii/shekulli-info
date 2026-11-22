import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { CSP } from '../../src/lib/headers.js';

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

describe('M7: Facebook SDK is opt-in', () => {
  it('no page loads connect.facebook.net from its HTML', () => {
    for (const page of pages) {
      expect(readFileSync(new URL(page, PUBLIC), 'utf8'), page).not.toContain('connect.facebook.net');
    }
  });
  it('article-page.js only injects the SDK from the click handler, with a current version', () => {
    const src = readFileSync(new URL('js/article-page.js', PUBLIC), 'utf8');
    expect(src).toMatch(/addEventListener\('click', \(\) => playFacebookVideo/);
    expect(src).toMatch(/sdk\.js#xfbml=1&version=v2[4-9]\.0/);
    expect(src).not.toMatch(/version=v1\d\.0/);
  });
});

describe('EXTRA-6: custom 404 page', () => {
  it('wrangler.toml serves 404.html for missing assets', () => {
    const toml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
    expect(toml).toMatch(/not_found_handling\s*=\s*"404-page"/);
  });
  it('404.html uses root-relative URLs so it works at any depth', () => {
    const html = readFileSync(new URL('404.html', PUBLIC), 'utf8');
    expect(html).not.toMatch(/(href|src)="(?!\/|https?:|#)/);
  });
});
