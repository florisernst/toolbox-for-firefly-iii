// ==UserScript==
// @name         ING Loan Exporter
// @namespace    ing-loan-exporter
// @version      1.0.0
// @description  Saves the transactions of your own mortgages at ING Germany (CSV). Not affiliated with ING.
// @match        https://banking.ing.de/app/obligo/*
// @run-at       document-start
// @noframes
// @sandbox      raw
// @grant        unsafeWindow
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// ==/UserScript==

// Raise @version with every change, otherwise installed scripts are not updated.
/* global module, unsafeWindow, GM_registerMenuCommand, GM_openInTab */
/* global GM_getValue, GM_setValue, GM_deleteValue */

/**
 * Opens the transactions of every mortgage in the background, as the links of the website do, and
 * reads them from the pages. Nothing is changed or sent anywhere else.
 */
(function () {
  'use strict';

  // The toolbox writes its address here when it serves the script
  const TOOLBOX_URL = '';

  // ---------------------------------------------------------------------------------------------
  // Turning the pages of the website into transactions (no access to page or network)
  // ---------------------------------------------------------------------------------------------

  const LOAN_NAMES = /baufinanzierung|darlehen|kredit/i;

  const textOf = (element) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim();

  /** "-1.234,56 €" in cents */
  function parseCents(text) {
    const digits = text.replace(/[^\d,-]/g, '');
    if (!/^-?\d+,\d{2}$/.test(digits)) throw new Error(`Unexpected amount: ${text}`);
    return Number(digits.replace(',', ''));
  }

  function findLoanLinks(page) {
    return [...page.querySelectorAll('a.g2p-account__row[href*="umsatzanzeige"]')]
      .filter((link) => LOAN_NAMES.test(textOf(link.querySelector('.g2p-account__headline'))))
      .map((link) => link.getAttribute('href'));
  }

  function readLoan(page) {
    return {
      name: textOf(page.querySelector('.g2p-banking-header__account__label')),
      iban: textOf(page.querySelector('.g2p-banking-header__account__iban')).replace(/\s/g, ''),
    };
  }

  function readTransactions(page) {
    return [...page.querySelectorAll('.g2p-transaction-group')].flatMap((group) => {
      const title = textOf(group.querySelector('.g2p-transaction-group__title'));
      const day = title.match(/(\d{2})\.(\d{2})\.(\d{4})/);
      if (!day) throw new Error(`Unexpected date: ${title}`);
      return [...group.querySelectorAll('.g2p-transaction-summary')].map((summary) => {
        const amountOf = (name) =>
          parseCents(
            textOf(summary.querySelector(`.g2p-transaction-summary__${name} .g2p-amount`))
          );
        const reference = textOf(summary.querySelector('.g2p-transaction-summary__reference'));
        const type = textOf(summary.querySelector('.g2p-transaction-summary__type'));
        return {
          date: `${day[3]}-${day[2]}-${day[1]}`,
          party: textOf(summary.querySelector('.g2p-transaction-summary__recipient')),
          type: type.slice(0, type.length - reference.length).trim(),
          reference: reference.replace(/^\/\s*/, ''),
          cents: amountOf('amount'),
          balanceCents: amountOf('balance'),
        };
      });
    });
  }

  /** The address that the link to older transactions requests; null when there are none */
  function findOlderUrl(page, source) {
    const link = page.querySelector('[data-click-action^="mehr_anzeigen.umsatzanzeige"]');
    if (!link) return null;
    const calls = source.matchAll(/Wicket\.Ajax\.ajax\((\{.*?\})\);/g);
    for (const [, json] of calls) {
      try {
        const call = JSON.parse(json);
        if (call.c === link.id) return call.u;
      } catch {
        // Other calls contain functions
      }
    }
    throw new Error('The link to older transactions could not be read.');
  }

  /** The answer to that request contains the changed parts of the page */
  function joinComponents(xml) {
    const components = xml.matchAll(/<component [^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/component>/g);
    return [...components].map(([, html]) => html).join('\n');
  }

  /**
   * Every page may repeat transactions of the one before. ING shows no transaction number, but the
   * balance afterwards makes a transaction unique.
   */
  function buildRows(loans, { from, skipDirectDebits }) {
    const rows = new Map();
    for (const { iban, name, transactions } of loans) {
      for (const { date, party, type, reference, cents, balanceCents } of transactions) {
        if (from && date < from) continue;
        if (skipDirectDebits && /lastschrift/i.test(type)) continue;
        const id = ['ing', iban, date, cents, balanceCents].join(':');
        rows.set(id, {
          id,
          date,
          amount: cents / 100,
          description: party || !reference ? type : `${type}: ${reference}`,
          account: name,
          accountIban: iban,
          otherName: party || 'ING',
          notes: reference,
        });
      }
    }
    return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
  }

  /** The columns are named like the fields of the CSV Importer of the toolbox */
  function toCsv(rows) {
    const quote = (value) => `"${String(value).replace(/\s+/g, ' ').trim().replace(/"/g, '""')}"`;
    const records = rows.map((row) => {
      const own = { name: row.account, iban: row.accountIban };
      const other = { name: row.otherName, iban: '' };
      const isOutgoing = row.amount < 0;
      const [source, destination] = isOutgoing ? [own, other] : [other, own];
      return {
        type: isOutgoing ? 'withdrawal' : 'deposit',
        date: row.date,
        amount: Math.abs(row.amount).toFixed(2),
        currency_code: 'EUR',
        description: row.description,
        source_name: source.name,
        source_iban: source.iban,
        destination_name: destination.name,
        destination_iban: destination.iban,
        external_id: row.id,
        notes: row.notes,
      };
    });
    return [Object.keys(records[0]), ...records.map((record) => Object.values(record).map(quote))]
      .map((line) => `${line.join(',')}\n`)
      .join('');
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      findLoanLinks,
      readLoan,
      readTransactions,
      findOlderUrl,
      joinComponents,
      buildRows,
      toCsv,
    };
    return;
  }

  // ---------------------------------------------------------------------------------------------
  // Handing the CSV over to the toolbox: this script also runs there, and passes the file on when
  // the CSV Importer is ready for it. Until then, it is kept in the storage of the script.
  // ---------------------------------------------------------------------------------------------

  const HANDOVER_LIFETIME_MS = 60 * 60 * 1000;

  function sendToToolbox(name, csv) {
    GM_setValue('handover', { name, csv, time: Date.now() });
    GM_openInTab(`${TOOLBOX_URL}/converter`, { active: true });
  }

  function passOnToImporter() {
    const handover = GM_getValue('handover', null);
    if (!handover) return;
    if (Date.now() - handover.time > HANDOVER_LIFETIME_MS) {
      GM_deleteValue('handover');
      return;
    }
    unsafeWindow.addEventListener('message', ({ origin, data }) => {
      if (origin !== TOOLBOX_URL || data?.type !== 'csv-importer-ready') return;
      const { name, csv } = GM_getValue('handover', null) ?? {};
      if (!csv) return;
      GM_deleteValue('handover');
      unsafeWindow.postMessage({ type: 'csv-import', name, csv }, TOOLBOX_URL);
    });
  }

  if (TOOLBOX_URL && location.origin === TOOLBOX_URL) {
    passOnToImporter();
    return;
  }

  // ---------------------------------------------------------------------------------------------
  // Reading the pages, with the login of the website
  // ---------------------------------------------------------------------------------------------

  const OVERVIEW = new URL('/app/obligo/obligo', location.href);
  const PAUSE_MS = 500;
  const MAX_PAGES = 30;

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const parse = (html) => new DOMParser().parseFromString(html, 'text/html');

  async function load(url, headers = {}) {
    const response = await unsafeWindow.fetch(url, { credentials: 'include', headers });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    // Without a login, ING answers with its login page
    if (!new URL(response.url).pathname.startsWith('/app/obligo/')) {
      throw new Error('Please log in to ING and try again.');
    }
    return { url: response.url, text: await response.text() };
  }

  async function loadLoan(url, from) {
    const { url: pageUrl, text } = await load(url);
    const loan = readLoan(parse(text));
    if (!loan.iban) throw new Error('A loan could not be read.');

    const transactions = [];
    let source = text;
    for (let count = 0; count < MAX_PAGES; count++) {
      const page = parse(count === 0 ? source : joinComponents(source));
      const found = readTransactions(page);
      transactions.push(...found);
      const olderUrl = findOlderUrl(page, source);
      if (!olderUrl || (from && found.some(({ date }) => date < from))) break;
      await wait(PAUSE_MS);
      const { pathname, search } = new URL(pageUrl);
      const answer = await load(new URL(olderUrl, pageUrl), {
        'Wicket-Ajax': 'true',
        'Wicket-Ajax-BaseURL': pathname.replace('/app/obligo/', '') + search,
        'X-Requested-With': 'XMLHttpRequest',
      });
      source = answer.text;
    }
    return { ...loan, transactions };
  }

  async function readRows(status) {
    status.show('ING export: reading the loans …');
    const from = fromInput.value;
    const overview = await load(OVERVIEW);
    const links = findLoanLinks(parse(overview.text));
    if (links.length === 0) throw new Error('No loans found under “Meine Konten”.');

    const loans = [];
    for (const [index, link] of links.entries()) {
      status.show(`ING export: loan ${index + 1} of ${links.length} …`);
      loans.push(await loadLoan(new URL(link, overview.url), from));
      await wait(PAUSE_MS);
    }
    const rows = buildRows(loans, { from, skipDirectDebits: directDebitInput.checked });
    if (rows.length === 0) throw new Error('No transactions found in this period.');
    return { rows, summary: `${rows.length} transactions of ${loans.length} loans` };
  }

  async function saveCsv(status) {
    const { rows, summary } = await readRows(status);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv' }));
    link.download = `ing-loans-${rows[0].date}-${rows.at(-1).date}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    return `${summary} saved.`;
  }

  async function sendCsv(status) {
    const { rows, summary } = await readRows(status);
    sendToToolbox('ing-loans.csv', toCsv(rows));
    return `${summary} handed over to the toolbox.`;
  }

  // ---------------------------------------------------------------------------------------------
  // Starting the export: from the Tampermonkey menu, or with the buttons on the pages
  // ---------------------------------------------------------------------------------------------

  let running = false;

  function createStatus() {
    const box = document.createElement('div');
    box.setAttribute('role', 'status');
    box.style.cssText =
      'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:14px 18px;max-width:340px;' +
      'border-radius:10px;background:#333;color:#fff;font:14px/1.4 system-ui,sans-serif;' +
      'box-shadow:0 2px 10px rgba(0,0,0,.3)';
    document.body.append(box);
    return {
      show: (text) => (box.textContent = text),
      close: (delay) => setTimeout(() => box.remove(), delay),
    };
  }

  async function start(exporter) {
    if (running) return;
    running = true;
    const controls = [...panel.querySelectorAll('input, button')];
    for (const control of controls) control.disabled = true;
    const status = createStatus();
    try {
      status.show(`ING export: ${await exporter(status)}`);
      status.close(10_000);
    } catch (error) {
      status.show(`ING export failed: ${error.message}`);
      status.close(15_000);
    }
    for (const control of controls) control.disabled = false;
    running = false;
  }

  const controlStyle =
    'padding:8px 12px;border:0;border-radius:8px;background:#fff;color:#333;font:inherit;' +
    'width:auto;height:auto;margin:0';

  const panel = document.createElement('div');
  panel.style.cssText =
    'position:fixed;left:16px;bottom:16px;z-index:2147483646;display:flex;flex-wrap:wrap;gap:8px;' +
    'align-items:center;padding:8px;border-radius:12px;background:#333;color:#fff;' +
    'font:14px/1.2 system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.3)';

  const fromInput = document.createElement('input');
  fromInput.type = 'date';
  fromInput.style.cssText = controlStyle;
  fromInput.title = 'Leave out transactions before this day';
  fromInput.setAttribute('aria-label', fromInput.title);

  const directDebitInput = document.createElement('input');
  directDebitInput.type = 'checkbox';
  directDebitInput.style.cssText = 'appearance:auto;position:static;opacity:1;margin:0 6px 0 0';
  directDebitInput.checked = GM_getValue('skipDirectDebits', true);
  directDebitInput.addEventListener('change', () =>
    GM_setValue('skipDirectDebits', directDebitInput.checked)
  );
  const directDebitLabel = document.createElement('label');
  directDebitLabel.style.cssText = 'display:flex;align-items:center;color:#fff;margin:0';
  directDebitLabel.title =
    'If you import the bank account that pays the instalments, they would appear twice.';
  directDebitLabel.append(directDebitInput, 'Without direct debits');

  function createButton(label, exporter) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = `${controlStyle};font-weight:600;cursor:pointer`;
    button.addEventListener('click', () => start(exporter));
    return button;
  }

  panel.append(fromInput, directDebitLabel);
  if (TOOLBOX_URL) panel.append(createButton('Send loans to toolbox', sendCsv));
  panel.append(createButton('Save loans (CSV)', saveCsv));

  const showPanel = () => document.body.append(panel);
  if (document.body) showPanel();
  else document.addEventListener('DOMContentLoaded', showPanel);

  if (TOOLBOX_URL) GM_registerMenuCommand('Send loans to toolbox', () => start(sendCsv));
  GM_registerMenuCommand('Save loans (CSV)', () => start(saveCsv));
})();
