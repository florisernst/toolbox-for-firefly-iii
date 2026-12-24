import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { useConverter } from './useConverter';

function loadUserScript(name: string): any {
  const module = { exports: {} };
  new Function('module', readFileSync(`public/${name}`, 'utf8'))(module);
  return module.exports;
}

describe('CSV Importer configuration for the user scripts', () => {
  it('reads the savings export of the Klarna user script', async () => {
    const { toCsv } = loadUserScript('klarna-purchase-exporter.user.js');
    const row = {
      date: '2026-01-05',
      currency: 'EUR',
      account: 'Holiday',
      accountIban: 'DE01',
      otherName: 'Klarna',
      otherIban: '',
    };
    const csv = toCsv([
      { ...row, id: '1', amount: 5.12, description: 'Zinsen,\n"Januar"' },
      { ...row, id: '2', amount: -0.27, description: 'Solidaritätszuschlag' },
      { ...row, id: '3', amount: -50, description: 'Move', otherIban: 'DE02', isInternal: true },
    ]);

    const converter = useConverter();
    converter.loadConfig(readFileSync('public/user-script-csv-config.json', 'utf8'));
    await converter.parseCSV(new File([csv], 'klarna-savings.csv'));

    expect(converter.validateForImport()).toMatchObject({
      valid: true,
      summary: { validRows: 3 },
    });
    const [interest, tax, transfer] = converter.getTransformedData();
    expect(interest).toEqual({
      type: 'deposit',
      date: '2026-01-05',
      amount: '5.12',
      currency_code: 'EUR',
      description: 'Zinsen, "Januar"',
      source_name: 'Klarna',
      source_iban: '',
      destination_name: 'Holiday',
      destination_iban: 'DE01',
      external_id: '1',
      notes: '',
    });
    expect(tax).toMatchObject({ type: 'withdrawal', amount: '0.27', source_iban: 'DE01' });
    expect(transfer).toMatchObject({ type: 'transfer', destination_iban: 'DE02' });
  });
});
