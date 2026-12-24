import { afterEach, describe, expect, it, vi } from 'vitest';
import { CARD_STATEMENT_COLUMNS, cardStatementConfig } from '@shared/utils/cardStatement';
import { useConverter } from './useConverter';

afterEach(() => vi.unstubAllGlobals());

describe('CSV Importer configuration for card statements', () => {
  it('assigns all columns and does not send empty values', async () => {
    const values = {
      type: 'withdrawal',
      date: '2030-01-05',
      due_date: '2030-01-04',
      amount: '2.90',
      currency_code: 'EUR',
      foreign_amount: '',
      foreign_currency_code: '',
      description: 'A "small", cafe',
      source_name: 'Card',
      destination_name: 'Cafe',
      external_id: 'mm-1',
      notes: 'A "small", cafe',
    };
    const row = CARD_STATEMENT_COLUMNS.map((c) => `"${values[c].replace(/"/g, '""')}"`).join(',');

    const converter = useConverter();
    converter.loadConfig(JSON.stringify(cardStatementConfig()));
    await converter.parseCSV(new File([`${CARD_STATEMENT_COLUMNS.join(',')}\n${row}`], 'x.csv'));
    expect(converter.validateForImport()).toMatchObject({ valid: true, warnings: [] });
    expect(converter.getTransformedData()).toEqual([values]);

    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(
          'data: {"type":"result","data":{"successful":1,"skipped":0,"failed":0,"errors":[]}}\n'
        )
    );
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('document', { cookie: '' });
    expect((await converter.importToFirefly()).successful).toBe(1);
    const { transactions } = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    const filled = Object.fromEntries(Object.entries(values).filter(([, value]) => value));
    expect(transactions).toEqual([filled]);
  });
});
