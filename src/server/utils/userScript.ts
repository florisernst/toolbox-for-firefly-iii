/** Served at the root of the toolbox */
export const USER_SCRIPTS = ['/klarna-purchase-exporter.user.js', '/ing-loan-exporter.user.js'];

const VERSION_LINE = /^(\/\/ @version\s.*)$/m;
const TOOLBOX_URL_LINE = "const TOOLBOX_URL = '';";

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
