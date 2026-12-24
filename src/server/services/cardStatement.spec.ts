import { describe, expect, it } from 'vitest';
import { convertCardStatement, findCardAccount, findPayee } from './cardStatement.js';
import type { FireflyAccount } from '../../shared/types/firefly.js';

function account(name: string, attributes: Partial<FireflyAccount['attributes']> = {}) {
  return {
    id: name,
    type: 'accounts',
    attributes: { name, active: true, account_role: null, account_number: null, ...attributes },
  } as FireflyAccount;
}

const card = (name: string, attributes = {}) =>
  account(name, { account_role: 'ccAsset', ...attributes });

const ACCOUNTS = {
  asset: [account('Giro', { account_role: 'defaultAsset' }), card('Karte')],
  expense: [account('BLUMEN MUSTERMANN'), account('Spotify')],
  revenue: [],
};

function statement(rows: string[], total: string): string {
  return [
    '\uFEFFKreditkartentransaktionen',
    'Kreditkarte;Kundennummer;Kartennummer;Karteninhaber',
    'Miles & More (Kreditkarte);1;1234********5678;ERIKA MUSTER',
    '',
    'Abrechnungsdatum: 3.2.2030',
    'Belegdatum;Eingangstag;Verwendungszweck;Fremdwährung;Betrag;Kurs;Betrag;Währung',
    ...rows,
    `Saldo:;;;;;;${total};EUR`,
    '',
  ].join('\r\n');
}

const read = (csv: string) => {
  const [header, ...rows] = csv.split('\n');
  return rows.map((row) =>
    Object.fromEntries(
      row
        .slice(1, -1)
        .split('","')
        .map((value, i) => [header.split(',')[i], value])
    )
  );
};

const FOREIGN = '18.1.2030;19.1.2030;SOME SHOP, 1 CITY, NY, USA;USD;-1.231;1,1;-1.206,29;EUR';
const COFFEE = '4.1.2030;5.1.2030;CAFE ECKE, 00000 Ort, DEU;EUR;-2,9;1,00000;-2,9;EUR';
const REFUND = '6.1.2030;7.1.2030;CAFE ECKE, 00000 Ort, DEU;EUR;5;1,00000;5;EUR';

describe('convertCardStatement', () => {
  it('converts purchases, refunds and foreign currencies', () => {
    const rows = read(convertCardStatement(statement([FOREIGN, REFUND], '-1.201,29'), ACCOUNTS));
    expect(rows[0]).toMatchObject({
      type: 'deposit',
      date: '2030-01-07',
      due_date: '2030-01-06',
      amount: '5.00',
      foreign_amount: '',
      source_name: 'CAFE ECKE',
      destination_name: 'Karte',
    });
    expect(rows[1]).toMatchObject({
      type: 'withdrawal',
      amount: '1206.29',
      foreign_amount: '1231.00',
      foreign_currency_code: 'USD',
      source_name: 'Karte',
      notes: 'SOME SHOP, 1 CITY, NY, USA',
    });
  });

  it('keeps equal purchases apart, with IDs that never change', () => {
    const ids = read(convertCardStatement(statement([COFFEE, COFFEE], '-5,8'), ACCOUNTS)).map(
      (row) => row.external_id
    );
    // sha256 of "4.1.2030|5.1.2030|CAFE ECKE, 00000 Ort, DEU|-2,9|1" and "…|2"
    expect(ids).toEqual(['mm-c6790994139eb9a93703e49f', 'mm-117421eba728f1b398a421aa']);
  });

  it('refuses incomplete statements', () => {
    expect(() => convertCardStatement(statement([COFFEE], '-5,8'), ACCOUNTS)).toThrow('2.90');
    const withoutTotal = statement([COFFEE], '-2,9').replace(/Saldo.*/, '');
    expect(() => convertCardStatement(withoutTotal, ACCOUNTS)).toThrow('no total');
  });
});

describe('findCardAccount', () => {
  it('prefers the card with the same number and never takes another card', () => {
    const other = card('Andere', { account_number: '1234 0000 0000 1111' });
    const mine = card('Meine', { account_number: '5678' });
    expect(findCardAccount([other, mine], '5678')).toBe('Meine');
    expect(findCardAccount([account('Giro'), card('Einzige')], '5678')).toBe('Einzige');
    expect(() => findCardAccount([other], '5678')).toThrow('5678');
    expect(() => findCardAccount([card('A'), card('B')], '5678')).toThrow('5678');
  });
});

describe('findPayee', () => {
  const names = [
    'BLUMEN MUSTERMANN SE + CO. KG',
    'Cafe',
    'DROGERIE',
    'Drogerie 17',
    'Amazon EU Sarl',
    'BAUMARKT NORD GM',
  ];
  it.each([
    ['AMZN Mktp DE*AB1, L2338 LUXEMBOURG', 'Amazon EU Sarl'],
    ['PAYPAL *SPOTIFY*P1, 1 X', 'Spotify'],
    ['MONATLICHER KARTENPREIS', 'Deutsche Bank AG'],
    ['Blumen Mustermann, 00000 Ort', 'BLUMEN MUSTERMANN SE + CO. KG'],
    ['CAFE 3135, 00000 Ort', 'Cafe'],
    ['Drogerie 3135, 00000 Ort', 'DROGERIE'],
    ['Baumarkt Nord GmbH, 00000 Ort', 'BAUMARKT NORD GM'],
    ['CAFETERIA SUED, 00000 Ort', 'CAFETERIA SUED'],
    ['PAYPAL *Neuer Laden, 1 X', 'Neuer Laden'],
  ])('%s', (text, payee) => expect(findPayee(text, names)).toBe(payee));
});
