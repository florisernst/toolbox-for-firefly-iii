import type { ConverterConfig, FireflyImportColumn } from '../types/converter.js';

/** Columns of a converted card statement. They are named like the Firefly III fields. */
export const CARD_STATEMENT_COLUMNS = [
  'type',
  'date',
  'due_date',
  'amount',
  'currency_code',
  'foreign_amount',
  'foreign_currency_code',
  'description',
  'source_name',
  'destination_name',
  'external_id',
  'notes',
] as const satisfies readonly FireflyImportColumn[];

export function isCardStatement(content: string): boolean {
  return (
    /^\uFEFF?Kreditkartentransaktionen\s/.test(content) &&
    content.includes('\nBelegdatum;Eingangstag;Verwendungszweck;')
  );
}

/** Configuration of the CSV Importer for a converted card statement */
export function cardStatementConfig(): Pick<ConverterConfig, 'name' | 'csvOptions' | 'swimlanes'> {
  return {
    name: 'Card statement',
    csvOptions: {
      delimiter: ',',
      quoteChar: '"',
      hasHeader: true,
      skipRows: 0,
      encoding: 'UTF-8',
    },
    swimlanes: CARD_STATEMENT_COLUMNS.map((column) => ({
      id: column,
      targetColumn: column,
      blocks: [{ id: `${column}-column`, type: 'column' as const, sourceColumn: column }],
      enabled: true,
    })),
  };
}
