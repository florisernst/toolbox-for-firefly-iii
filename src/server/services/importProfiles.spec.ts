import { describe, expect, it } from 'vitest';
import type { FireflyAccount } from '../../shared/types/firefly.js';
import {
  findOwnAccount,
  findPayee,
  matchesProfile,
  parseImportProfile,
  prepareFile,
} from './importProfiles.js';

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
  asset: [account('Checking', { account_role: 'defaultAsset' }), card('Card')],
  expense: [account('CAFE CORNER')],
  revenue: [account('Shop refunds')],
};

const SOURCE = {
  detect: ['Example Bank', 'Date;Text;Amount'],
  delimiter: ';',
  decimalSeparator: ',',
  header: 'Date;',
  rows: { column: 'Date', matches: '^\\d' },
  total: { label: 'Total:', column: 'Amount (2)' },
  columns: [
    { type: 'account', name: 'Account', role: 'ccAsset', number: '\\*+(\\d{4})' },
    { type: 'payee', name: 'Payee', from: 'Text', pattern: '^(.*?),', amount: 'Amount (2)' },
    { type: 'id', name: 'ID', prefix: 'ex-', columns: ['Date', 'Text', 'Amount (2)'] },
  ],
};
const SWIMLANES = [
  {
    id: 'date',
    targetColumn: 'date',
    enabled: true,
    blocks: [{ id: 'b', type: 'column', sourceColumn: 'Date' }],
  },
];
const profileJson = (source: object = {}) =>
  JSON.stringify({ name: 'Example', source: { ...SOURCE, ...source }, swimlanes: SWIMLANES });

const file = (rows: string[], total: string) =>
  [
    '\uFEFFExample Bank;1234****5678',
    '',
    'Date;Text;Amount;Amount;Currency',
    ...rows,
    'see terms;;;;',
    `Total:;;;${total};EUR`,
    '',
  ].join('\r\n');

const COFFEE = '4.1.2030;"Cafe Corner, ""Old"" Town";-3,00;-2,90;EUR';
const REFUND = '5.1.2030;Cafe Corner, Town;0;1.000,00;EUR';

const prepare = (content: string, source = {}) =>
  prepareFile(content, parseImportProfile(profileJson(source)), ACCOUNTS)
    .split('\n')
    .map((line) => line.slice(1, -1).split('","'));

describe('prepareFile', () => {
  it('keeps the transactions and adds the columns of the profile', () => {
    const [headers, coffee, refund, ...others] = prepare(file([COFFEE, REFUND], '997,10'));
    expect(headers).toEqual([
      ...['Date', 'Text', 'Amount', 'Amount (2)', 'Currency'],
      ...['Account', 'Payee', 'ID'],
    ]);
    expect(coffee.slice(0, 7)).toEqual([
      ...['4.1.2030', 'Cafe Corner, ""Old"" Town', '-3,00', '-2,90', 'EUR'],
      ...['Card', 'CAFE CORNER'],
    ]);
    expect(refund[6]).toBe('Cafe Corner');
    expect(others).toEqual([]);
  });

  it('keeps equal transactions apart, with IDs that never change', () => {
    const row = '4.1.2030;A;0;-2,9;EUR';
    const ids = prepare(file([row, row], '-5,8')).map((fields) => fields.at(-1));
    // sha256 of "4.1.2030|A|-2,9|1" and "4.1.2030|A|-2,9|2"
    expect(ids).toEqual(['ID', 'ex-3c135c01bfe2abd9ef454434', 'ex-d80be0b2a1ac7ac3cf8630ad']);
  });

  it('refuses incomplete files', () => {
    expect(() => prepare(file([COFFEE], '-5,80'))).toThrow('2.90');
    expect(() => prepare(file([COFFEE], '-2,90').replace(/Total.*/, ''))).toThrow('no total');
    expect(() => prepare('Example Bank')).toThrow('Date;');
    expect(() => prepare(file([COFFEE], '-2,90'), { rows: { column: 'X', matches: '' } })).toThrow(
      'no column "X"'
    );
  });
});

describe('parseImportProfile', () => {
  it('tells what is wrong', () => {
    expect(() => parseImportProfile('{')).toThrow('JSON');
    expect(() => parseImportProfile(profileJson({ detect: [] }))).toThrow('source.detect');
    expect(() => parseImportProfile(profileJson({ delimeter: ',' }))).toThrow('delimeter');
    expect(() =>
      parseImportProfile(profileJson({ rows: { column: 'Date', matches: '(' } }))
    ).toThrow('regular expression');
  });

  it('recognizes a file only by all texts', () => {
    const { source } = parseImportProfile(profileJson());
    expect(matchesProfile('Example Bank\nDate;Text;Amount;', source)).toBe(true);
    expect(matchesProfile('Example Bank', source)).toBe(false);
  });
});

describe('findOwnAccount', () => {
  const definition = { role: 'ccAsset', number: '\\*+(\\d{4})' };
  const find = (accounts: FireflyAccount[]) => findOwnAccount(accounts, definition, 'Card ***5678');

  it('prefers the account with the same number and never takes another one', () => {
    const other = card('Other', { account_number: '1234 0000 0000 1111' });
    const mine = card('Mine', { account_number: '5678' });
    expect(find([other, mine])).toBe('Mine');
    expect(find([account('Checking'), card('Only')])).toBe('Only');
    expect(() => find([other])).toThrow('5678');
    expect(() => find([card('A'), card('B')])).toThrow('5678');
  });
});

describe('findPayee', () => {
  const names = [
    'FLOWERS EXAMPLE SE + CO. KG',
    'Cafe',
    'DRUGSTORE',
    'Drugstore 17',
    'BUILDER NORTH',
  ];
  const definition = {
    pattern: '^(?:PAYPAL \\*)?(.*?)(?:, |$)',
    aliases: [{ matches: '^AMZN', name: 'Amazon' }],
  };
  it.each([
    ['AMZN Mktp DE*AB1, L2338 LUXEMBOURG', 'Amazon'],
    ['Flowers Example, 00000 Town', 'FLOWERS EXAMPLE SE + CO. KG'],
    ['CAFE 3135, 00000 Town', 'Cafe'],
    ['Drugstore 3135, 00000 Town', 'DRUGSTORE'],
    ['Builder Northern Ltd, 00000 Town', 'BUILDER NORTH'],
    ['CAFETERIA SOUTH, 00000 Town', 'CAFETERIA SOUTH'],
    ['PAYPAL *New Shop, 1 X', 'New Shop'],
  ])('%s', (text, payee) => expect(findPayee(text, definition, names)).toBe(payee));
});
