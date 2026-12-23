const VERSION_LINE = /^(\/\/ @version\s.*)$/m;

/**
 * Tell the user script manager where to look for new versions of a script.
 */
export function addUpdateUrl(script: string, url: string): string {
  return script.replace(
    VERSION_LINE,
    (line) => `${line}\n// @updateURL    ${url}\n// @downloadURL  ${url}`
  );
}
