const GENERIC_PAYEE_WORDS = new Set(['gmbh', 'limited', 'europe', 'paypal']);
const MIN_WORD_LENGTH = 4;
const MIN_PREFIX_LENGTH = 5;

const squeeze = (text: string): string =>
  text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Whether a statement text names the payee. Card statements shorten it and drop the spaces,
 * e.g. "PAYPAL *EXAMPLESHO" for "Example Shop Ltd".
 */
export function mentionsPayee(description: string, payee: string): boolean {
  const text = squeeze(description.replace(/^paypal[^*]*\*/i, ''));
  if (!text) return false;

  const prefix = squeeze(payee).slice(0, MIN_PREFIX_LENGTH);
  if (prefix.length === MIN_PREFIX_LENGTH && text.startsWith(prefix)) return true;

  return payee
    .split(/[\s.,&/-]+/)
    .map(squeeze)
    .some(
      (word) =>
        word.length >= MIN_WORD_LENGTH && !GENERIC_PAYEE_WORDS.has(word) && text.includes(word)
    );
}
