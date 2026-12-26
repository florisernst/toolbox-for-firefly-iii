import { describe, expect, it } from 'vitest';
import { addToolboxUrl, parseUserScript } from './userScript.js';

const SCRIPT = `// ==UserScript==
// @name         Example Bank Exporter
// @version      1.0.0
// @description  Saves your transactions
// @match        https://bank.example.com/*
// ==/UserScript==

(function () {
  const TOOLBOX_URL = '';
})();
`;

describe('addToolboxUrl', () => {
  it('adds the address and changes nothing else', () => {
    const origin = 'https://toolbox.example.com';
    const url = `${origin}/api/user-scripts/example.user.js`;
    const header =
      `// @updateURL    ${url}\n// @downloadURL  ${url}\n` + `// @match        ${origin}/*\n`;

    const result = addToolboxUrl(SCRIPT, origin, '/api/user-scripts/example.user.js');

    expect(result.indexOf(header)).toBeGreaterThan(0);
    expect(result.indexOf(header)).toBeLessThan(result.indexOf('// ==/UserScript=='));
    expect(result).toContain(`const TOOLBOX_URL = "${origin}";`);
    expect(
      result.replace(header, '').replace(`TOOLBOX_URL = "${origin}"`, "TOOLBOX_URL = ''")
    ).toBe(SCRIPT);
  });
});

describe('parseUserScript', () => {
  it('reads the header', () => {
    expect(parseUserScript(SCRIPT)).toEqual({
      name: 'Example Bank Exporter',
      description: 'Saves your transactions',
      matches: ['https://bank.example.com/*'],
    });
    expect(parseUserScript(SCRIPT.replace(/\n/g, '\r\n')).name).toBe('Example Bank Exporter');
  });

  it('reads what the script makes', () => {
    const withOutputs = (...values: string[]) =>
      SCRIPT.replace(
        '// ==/UserScript==',
        [...values.map((value) => `// @toolbox      ${value}`), '// ==/UserScript=='].join('\n')
      );
    expect(parseUserScript(withOutputs('csv', 'purchases')).outputs).toEqual(['csv', 'purchases']);
    expect(() => parseUserScript(withOutputs('pdf'))).toThrow('@toolbox pdf');
  });

  it.each(['name', 'version', 'match'])('refuses scripts without @%s', (key) => {
    const script = SCRIPT.replace(new RegExp(`// @${key} .*\n`), '');
    expect(() => parseUserScript(script)).toThrow(`@${key}`);
  });

  it('refuses other files', () => {
    expect(() => parseUserScript('alert(1)')).toThrow('not a user script');
  });
});
