import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';

const script = readFileSync('public/ing-loan-exporter.user.js', 'utf8');
const module: { exports: any } = { exports: {} };
new Function('module', script)(module);
const {
  findLoanLinks,
  readLoan,
  readTransactions,
  findOlderUrl,
  joinComponents,
  buildRows,
  toCsv,
} = module.exports;

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

const amount = (euros: string, cents: string) =>
  `<span class="g2p-amount"> ${euros},<span class="g2p-amount--sup">${cents}</span>&nbsp;€ </span>`;

const transaction = (
  party: string,
  type: string,
  reference: string,
  cents: string[],
  balance: string[]
) => `
  <div class="g2p-transaction-item"><div class="g2p-transaction-summary">
    <div class="g2p-transaction-summary__recipient"><span>${party}</span></div>
    <div class="g2p-transaction-summary__type"> ${type}
      ${reference && `<span class="g2p-transaction-summary__reference">/&nbsp;${reference}</span>`}
    </div>
    <div class="g2p-transaction-summary__balance">
      <span>Kontosaldo nachher:</span> ${amount(balance[0], balance[1])}
    </div>
    <span class="g2p-transaction-summary__amount">
      <span>Summe:</span> ${amount(cents[0], cents[1])}
    </span>
  </div></div>`;

const group = (day: string, ...transactions: string[]) => `
  <div class="g2p-transaction-group">
    <span class="g2p-transaction-group__title">${day}</span>${transactions.join('')}
  </div>`;

const november = group(
  '30.11.2026',
  transaction('Doe, Jane', 'Lastschrifteinzug', 'ZINSEN 100,00', ['+500', '00'], ['-99.600', '00']),
  transaction('', 'Zinsen', '', ['-100', '05'], ['-100.100', '00']),
  transaction(
    'State Office',
    'Vermögenswirksame Leistungen',
    'VL Doe',
    ['+40', '00'],
    ['-99.999', '95']
  )
);
const october = group(
  '30.10.2026',
  transaction('', 'Zinsen', '', ['-1.100', '50'], ['-100.039', '95'])
);

const page = `
  <div class="g2p-banking-header__account__label"><span>Baufinanzierung</span></div>
  <div class="g2p-banking-header__account__iban"><span>DE00 1000 0000 0000 0000 01</span></div>
  ${november}
  <a href="#" data-click-action="mehr_anzeigen.umsatzanzeige.link" id="id2">Older</a>`;
const source = `${page}<script>
  Wicket.Ajax.ajax({"u":"./umsatzanzeige?x=1","c":"id1","bh":[function(attrs){}]});;
  Wicket.Ajax.ajax({"u":"./umsatzanzeige?x=2","c":"id2","e":"click","pd":true});;</script>`;

describe('ING loan user script', () => {
  it('finds the loans among the accounts', () => {
    const account = (name: string, href: string) =>
      `<a class="g2p-account__row" href="${href}">
        <span class="g2p-account__headline"><span>${name}</span></span></a>`;
    const overview = parse(
      account('Girokonto', './umsatzanzeige?x=a') +
        account('Baufinanzierung', './umsatzanzeige?x=b') +
        account('Baufinanzierung', './umsatzanzeige?x=c')
    );
    expect(findLoanLinks(overview)).toEqual(['./umsatzanzeige?x=b', './umsatzanzeige?x=c']);
  });

  it('reads the transactions of a loan', () => {
    expect(readLoan(parse(page))).toEqual({
      name: 'Baufinanzierung',
      iban: 'DE00100000000000000001',
    });
    expect(readTransactions(parse(page))).toEqual([
      {
        date: '2026-11-30',
        party: 'Doe, Jane',
        type: 'Lastschrifteinzug',
        reference: 'ZINSEN 100,00',
        cents: 50000,
        balanceCents: -9960000,
      },
      {
        date: '2026-11-30',
        party: '',
        type: 'Zinsen',
        reference: '',
        cents: -10005,
        balanceCents: -10010000,
      },
      {
        date: '2026-11-30',
        party: 'State Office',
        type: 'Vermögenswirksame Leistungen',
        reference: 'VL Doe',
        cents: 4000,
        balanceCents: -9999995,
      },
    ]);
  });

  it('refuses amounts it does not understand', () => {
    const changed = page.replace('-100,<span', '-100.<span');
    expect(() => readTransactions(parse(changed))).toThrow('Unexpected amount');
  });

  it('follows the link to older transactions', () => {
    expect(findOlderUrl(parse(source), source)).toBe('./umsatzanzeige?x=2');
    expect(findOlderUrl(parse(october), october)).toBeNull();
    expect(() => findOlderUrl(parse(page), page)).toThrow('older transactions');

    const answer = `<ajax-response><component id="a" ><![CDATA[${october}]]></component><component id="b" ><![CDATA[<i></i>]]></component></ajax-response>`;
    expect(readTransactions(parse(joinComponents(answer)))).toHaveLength(1);
  });

  it('exports interest and other payments, without repeated ones and direct debits', () => {
    const loan = { name: 'Baufinanzierung', iban: 'DE01' };
    const newer = readTransactions(parse(page));
    const older = readTransactions(parse(november + october));
    const loans = [{ ...loan, transactions: [...newer, ...older] }];

    expect(buildRows(loans, { skipDirectDebits: false })).toHaveLength(4);
    expect(buildRows(loans, { skipDirectDebits: true, from: '2026-11-01' })).toHaveLength(2);

    const lines = toCsv(buildRows(loans, { skipDirectDebits: true })).split('\n');
    expect(lines).toHaveLength(5);
    expect(lines[1]).toBe(
      '"withdrawal","2026-10-30","1100.50","EUR","Zinsen","Baufinanzierung","DE01","ING","",' +
        '"ing:DE01:2026-10-30:-110050:-10003995",""'
    );
    expect(lines[3]).toBe(
      '"deposit","2026-11-30","40.00","EUR","Vermögenswirksame Leistungen","State Office","",' +
        '"Baufinanzierung","DE01","ing:DE01:2026-11-30:4000:-9999995","VL Doe"'
    );
  });
});
