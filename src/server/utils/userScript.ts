/** Fields between "// ==UserScript==" and "// ==/UserScript==" */
export interface UserScriptHeader {
  name: string;
  description?: string;
  /** Websites that the script runs on */
  matches: string[];
}

const HEADER = /^\/\/ ==UserScript==\s*$([\s\S]*?)^\/\/ ==\/UserScript==\s*$/m;
const VERSION_LINE = /^(\/\/ @version[ \t]+\S.*)$/m;
const TOOLBOX_URL_LINE = "const TOOLBOX_URL = '';";

/** Read the header of a user script, with an error that tells what is missing */
export function parseUserScript(script: string): UserScriptHeader {
  const header = HEADER.exec(script)?.[1];
  if (!header) throw new Error('This is not a user script: it has no "==UserScript==" header');
  const valuesOf = (key: string) =>
    [...header.matchAll(new RegExp(`^// @${key}[ \\t]+(.+?)\\s*$`, 'gm'))].map(
      ([, value]) => value
    );

  const [name] = valuesOf('name');
  const [description] = valuesOf('description');
  const matches = [...valuesOf('match'), ...valuesOf('include')];
  if (!name) throw new Error('The header of the user script has no @name');
  if (!VERSION_LINE.test(header)) throw new Error('The header of the user script has no @version');
  if (matches.length === 0) throw new Error('The header of the user script has no @match');
  return { name, matches, ...(description && { description }) };
}

/**
 * Tell a user script the address of this toolbox: the user script manager looks for new versions
 * there, and the script can pass its file on to the CSV Importer.
 */
export function addToolboxUrl(script: string, origin: string, path: string): string {
  const url = `${origin}${path}`;
  return script
    .replace(
      VERSION_LINE,
      (line) =>
        `${line}\n// @updateURL    ${url}\n// @downloadURL  ${url}\n// @match        ${origin}/*`
    )
    .replace(TOOLBOX_URL_LINE, () => `const TOOLBOX_URL = ${JSON.stringify(origin)};`);
}
