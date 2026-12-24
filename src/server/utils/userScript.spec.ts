import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addToolboxUrl, USER_SCRIPTS } from './userScript.js';

describe('addToolboxUrl', () => {
  it.each(USER_SCRIPTS)('adds the address to %s and changes nothing else', (path) => {
    const script = readFileSync(`public${path}`, 'utf8');
    const origin = 'https://toolbox.example.com';
    const header =
      `// @updateURL    ${origin}${path}\n// @downloadURL  ${origin}${path}\n` +
      `// @match        ${origin}/*\n`;

    const result = addToolboxUrl(script, origin, path);

    expect(result.indexOf(header)).toBeGreaterThan(0);
    expect(result.indexOf(header)).toBeLessThan(result.indexOf('// ==/UserScript=='));
    expect(result).toContain(`const TOOLBOX_URL = "${origin}";`);
    expect(
      result.replace(header, '').replace(`TOOLBOX_URL = "${origin}"`, "TOOLBOX_URL = ''")
    ).toBe(script);
  });
});
