import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addUpdateUrl } from './userScript.js';

describe('addUpdateUrl', () => {
  it('adds the address to the header of the script and changes nothing else', () => {
    const script = readFileSync('public/klarna-purchase-exporter.user.js', 'utf8');
    const url = 'https://toolbox.example.com/klarna-purchase-exporter.user.js';
    const added = `// @updateURL    ${url}\n// @downloadURL  ${url}\n`;

    const result = addUpdateUrl(script, url);

    expect(result.indexOf(added)).toBeGreaterThan(0);
    expect(result.indexOf(added)).toBeLessThan(result.indexOf('// ==/UserScript=='));
    expect(result.replace(added, '')).toBe(script);
  });
});
