import { describe, it, expect } from 'vitest';
import { guessCategory } from '../../src/lib/category.js';

describe('Section sorting', () => {
  it("the editors' hashtags decide", () => {
    expect(guessCategory('Koncert në Prishtinë #kulturë')).toBe('Kulturë');
    expect(guessCategory('Qeveria miraton buxhetin #ekonomi')).toBe('Ekonomi');
    expect(guessCategory('Ndeshje e madhe #sport')).toBe('Sport');
  });

  it('close typos of the longer hashtags still count, short real words do not', () => {
    expect(guessCategory('Lajm #pilitikë')).toBe('Politikë');
    expect(guessCategory('Lajm #ekonomj')).toBe('Ekonomi');
    expect(guessCategory('Reshje #borë në Prishtinë')).toBe('Kosovë'); // "borë" = snow, not #botë
  });

  it('words ending in ë now match (JavaScript \\b used to miss them)', () => {
    expect(guessCategory('Muzikë dhe kulturë në qytet')).toBe('Kulturë');
    expect(guessCategory('Një këngë e re')).toBe('Kulturë');
  });

  it('untagged culture/sport news in a Kosovo town is not filed as "Kosovë"', () => {
    expect(guessCategory('Koncert i madh në Prishtinë me këngëtarët shqiptarë')).toBe('Kulturë');
    expect(guessCategory('Ndeshja e futbollit në Prizren')).toBe('Sport');
    expect(guessCategory('Aksident në Ferizaj')).toBe('Kosovë');
  });

  it('whole words only for short culture words ("filmuar" is not "film")', () => {
    expect(guessCategory('Grabitja në Gjakovë, gjithçka është filmuar')).toBe('Kosovë');
  });

  it('falls back to Lajme', () => {
    expect(guessCategory('Moti nesër')).toBe('Lajme');
    expect(guessCategory('')).toBe('Lajme');
  });
});
