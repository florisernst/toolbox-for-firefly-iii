// ==UserScript==
// @name         Klarna Purchase Exporter
// @namespace    klarna-purchase-exporter
// @version      1.3.0
// @description  Saves your own Klarna purchases (JSON) and savings accounts (CSV). Not affiliated with Klarna.
// @match        https://app.klarna.com/*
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
 * Repeats the read requests that the Klarna website itself makes, with the headers of the
 * website. These include the login, which stays in the page and is not part of the file.
 */
(function () {
  'use strict';

  // The toolbox writes its address here when it serves the script
  const TOOLBOX_URL = '';

  // ---------------------------------------------------------------------------------------------
  // Turning the answers of the website into purchases (no access to page or network)
  // ---------------------------------------------------------------------------------------------

  const isObject = (value) => typeof value === 'object' && value !== null;

  const toAmount = (money) =>
    Number.isFinite(money?.amount)
      ? { amount: money.amount / 100, currency: money.currency }
      : null;

  /** All payments of the lists "completed" and "active", grouped by purchase */
  function groupPayments(completed, active) {
    const purchases = new Map();
    const add = (item, status) => {
      const target = item.actions?.find(
        (action) => action.type === 'navigate-to-transaction-detail-page'
      )?.value;
      if (!target?.transaction_krn) return;

      const key = `${target.transaction_krn}|${target.capture_krn ?? ''}`;
      if (!purchases.has(key)) {
        purchases.set(key, {
          transactionKrn: target.transaction_krn,
          captureKrn: target.capture_krn ?? null,
          merchant: item.title?.value ?? '',
          payments: [],
        });
      }
      const money = toAmount(item.metadata?.amount);
      if (!money) return;
      purchases.get(key).payments.push({
        date: item.metadata.calendar_date ?? null,
        ...money,
        status,
        source: findSource(item.details),
      });
    };

    for (const item of completed?.data?.payment_items ?? []) add(item, 'paid');
    for (const item of active?.data?.payment_items ?? []) add(item, 'open');
    return [...purchases.values()];
  }

  /** Purchases with a payment in the year, or all without a year. They keep all their payments. */
  function filterByYear(purchases, year) {
    if (!year) return purchases;
    return purchases.filter(({ payments }) =>
      payments.some(({ date }) => date?.startsWith(`${year}-`))
    );
  }

  /** Last digits of the card or account, such as "2600" */
  function findSource(details) {
    const match = JSON.stringify(details ?? null).match(/"masked_id":"[^"]*?(\d{4})"/);
    return match ? match[1] : null;
  }

  const RECEIPT_ROWS = {
    SHIPPING_FEE: 'shipping',
    DISCOUNT: 'discount',
    RETURNS: 'returns',
    SURCHARGE: 'surcharge',
  };

  function buildPurchase(group, detail, toLocalDate) {
    const section = (name) =>
      detail.sectionsList?.find((entry) => entry.sectionName === name)?.sectionData;

    const items = (section('OrderSummarySection')?.lineItems?.items ?? []).map((item) => ({
      name: item.name,
      quantity: item.quantity ?? 1,
      amount: (item.totalAmount?.amount ?? 0) / 100,
      returned: Boolean(item.returnedStatus || item.refundedAmount?.amount),
    }));

    // Row titles depend on the language, their ids do not
    const receipt = [];
    collect(section('OrderSummarySection')?.oneReceipt, '_rawAmount', (row) =>
      receipt.push({ id: row.id, title: row.title?.content ?? '', amount: row._rawAmount / 100 })
    );
    const extras = {};
    for (const row of receipt) {
      const field = RECEIPT_ROWS[row.id];
      if (field) extras[field] = row.amount;
    }

    const copyValues = (name) => {
      const values = [];
      collect(section(name)?.rows, 'toast_success_message', (action) => values.push(action.value));
      return values.filter((value) => typeof value === 'string');
    };
    const [klarnaReference = null, merchantReference = null] = copyValues('SupportSection');

    const refunds = (section('ReturnsAndRefundsV2Section')?.refundDetails?.rows ?? [])
      .map((row) => ({ ...toAmount(row.amount), text: row.title?.content ?? '' }))
      .filter((refund) => refund.amount);

    const header = section('TransactionHeaderSection')?.data;

    return {
      id: group.transactionKrn,
      captureId: group.captureKrn,
      merchant: header?.brand?.displayName || group.merchant,
      date: detail.createdAt ? toLocalDate(detail.createdAt) : null,
      reference:
        copyValues('PaymentDetailsSection').find((value) => /^\d{13}$/.test(value)) ?? null,
      klarnaReference,
      merchantReference,
      total: parseAmountText(header?.mainAmount?.text),
      currency: group.payments[0]?.currency ?? null,
      items,
      ...extras,
      receipt,
      payments: [...group.payments].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')),
      refunds,
    };
  }

  /** Calls back for every object that has the key, however deep it is */
  function collect(value, key, callback) {
    if (!isObject(value)) return;
    if (!Array.isArray(value) && key in value) callback(value);
    for (const child of Object.values(value)) collect(child, key, callback);
  }

  /** "1.234,56 €", "€1,234.56" and the like: the last separator is the decimal one */
  function parseAmountText(text) {
    const match = text?.match(/-?\d[\d.,\s\u00a0’']*/);
    if (!match) return null;
    const digits = match[0].replace(/[^\d.,-]/g, '');
    const decimal = digits.match(/^(.*)[.,](\d{2})$/);
    const value = decimal
      ? `${decimal[1].replace(/[.,]/g, '')}.${decimal[2]}`
      : digits.replace(/[.,]/g, '');
    return Number(value);
  }

  const TAXES = {
    CAPITAL_GAINS_TAX: 'Kapitalertragsteuer',
    SURCHARGE_TAX: 'Solidaritätszuschlag',
    CHURCH_TAX: 'Kirchensteuer',
  };

  const MAIN_ACCOUNT_NAME = 'Klarna Girokonto';

  const normalizeIban = (iban) => (iban ?? '').replace(/\s/g, '').toUpperCase();

  function describeTransaction(node) {
    const category = node.depositTaxCategory ?? '';
    if (category) {
      const tax = TAXES[category.replace(/_REFUND$/, '')] ?? category;
      return category.endsWith('_REFUND') ? `${tax} (Erstattung)` : tax;
    }
    if (node.__typename === 'DepositFlexibleCapitalizationTransaction') return 'Zinsen';
    if (node.__typename === 'PoolTransaction') return node.personalNote || 'Umbuchung';
    return node.referenceMessage || node.otherParty?.name || node.__typename;
  }

  /**
   * One row per transaction. A transfer between two of the accounts is listed by both of them,
   * but becomes a single row, on the side that pays.
   *
   * @param accounts {id, isMain, name, iban, nodes} with the transactions as nodes
   * @param from First day to include, as YYYY-MM-DD
   * @param excludedIbans Accounts whose own statements already contain the transfers
   */
  function buildSavingsRows(accounts, { year, from, excludedIbans = [], toLocalDate }) {
    const byId = new Map(accounts.map((account) => [account.id, account]));
    const nameOf = (account) => (account.isMain ? MAIN_ACCOUNT_NAME : account.name);
    const excluded = new Set(excludedIbans.map(normalizeIban));

    return accounts
      .flatMap((account) =>
        account.nodes.map((node) => {
          const other = byId.get(node.otherParty?.id);
          // The ID of another bank account is its IBAN
          const isBankAccount = /^[A-Z]{2}\d{2}[A-Z0-9 ]{10,}$/i.test(node.otherParty?.id ?? '');
          return {
            date: toLocalDate(node.createdAt),
            amount: node.amount.value / 100,
            currency: node.amount.currency,
            description: describeTransaction(node),
            account: nameOf(account),
            accountIban: normalizeIban(account.iban),
            otherName: other ? nameOf(other) : (node.otherParty?.name ?? ''),
            otherIban: normalizeIban(other?.iban ?? (isBankAccount ? node.otherParty.id : '')),
            id: node.krn,
            isInternal: !!other,
          };
        })
      )
      .filter((row) => !year || row.date.startsWith(`${year}-`))
      .filter((row) => !from || row.date >= from)
      .filter((row) => (row.isInternal ? row.amount < 0 : !excluded.has(row.otherIban)))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  /**
   * The first columns are named like the fields of the CSV Importer of the toolbox. The last ones
   * describe the same from the view of the Klarna account, for the Firefly III Data Importer.
   */
  function toCsvRecord(row) {
    const own = { name: row.account, iban: row.accountIban };
    const other = { name: row.otherName, iban: row.otherIban };
    const isOutgoing = row.amount < 0;
    const [source, destination] = isOutgoing ? [own, other] : [other, own];
    return {
      type: row.isInternal ? 'transfer' : isOutgoing ? 'withdrawal' : 'deposit',
      date: row.date,
      amount: Math.abs(row.amount).toFixed(2),
      currency_code: row.currency,
      description: row.description,
      source_name: source.name,
      source_iban: source.iban,
      destination_name: destination.name,
      destination_iban: destination.iban,
      external_id: row.id,
      notes: '',
      signed_amount: row.amount.toFixed(2),
      account_name: own.name,
      account_iban: own.iban,
      opposing_name: other.name,
      opposing_iban: other.iban,
    };
  }

  /** Without line breaks in the values, because not every importer can read them */
  function toCsv(rows) {
    const quote = (value) => `"${String(value).replace(/\s+/g, ' ').trim().replace(/"/g, '""')}"`;
    const records = rows.map(toCsvRecord);
    return [Object.keys(records[0]), ...records.map((record) => Object.values(record).map(quote))]
      .map((line) => `${line.join(',')}\n`)
      .join('');
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      groupPayments,
      filterByYear,
      buildPurchase,
      parseAmountText,
      buildSavingsRows,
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
  // Reading from the website
  // ---------------------------------------------------------------------------------------------

  const page = unsafeWindow;
  const FEATURE = 'post_purchase_bff/post-purchase/feature';
  const PAUSE_MS = 250;
  const TRANSACTIONS_PER_PAGE = 100;

  const TRANSACTION_FIELDS = `
    __typename
    iban
    name
    transactionConnection(first: $first, after: $after) {
      edges {
        node {
          __typename
          krn
          createdAt
          otherParty { __typename id name }
          amount { value currency }
          ... on IncomingSEPATransfer { referenceMessage }
          ... on OutgoingSEPATransfer { referenceMessage }
          ... on PoolTransaction { personalNote }
          ... on DepositTaxTransaction { depositTaxCategory }
        }
      }
      pageInfo { endCursor hasNextPage }
    }`;
  const TRANSACTIONS_QUERY = `
    query GetTransactions($id: ID!, $first: Int = 20, $after: String) {
      account(id: $id) {
        ... on PoolAccount {${TRANSACTION_FIELDS}}
        ... on CurrentAccount {${TRANSACTION_FIELDS}}
      }
    }`;

  let session = null;
  let running = false;

  function remember(url, headers) {
    const { origin, pathname } = new URL(url, location.href);
    const prefix = pathname.match(/^\/[\w-]+\/api\//)?.[0];
    if (origin !== location.origin || !prefix || !headers.authorization) return;
    session = { prefix, headers };
  }

  const originalFetch = page.fetch;
  page.fetch = function (input, init) {
    try {
      const request = input instanceof page.Request ? input : null;
      const headers = new page.Headers(init?.headers ?? request?.headers);
      remember(request ? request.url : String(input), Object.fromEntries(headers));
    } catch {
      // Never get in the way of the website
    }
    return originalFetch.apply(this, arguments);
  };

  const { open, setRequestHeader, send } = page.XMLHttpRequest.prototype;
  const requests = new WeakMap();
  page.XMLHttpRequest.prototype.open = function (method, url) {
    requests.set(this, { url: String(url), headers: {} });
    return open.apply(this, arguments);
  };
  page.XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const request = requests.get(this);
    if (request) request.headers[name.toLowerCase()] = value;
    return setRequestHeader.apply(this, arguments);
  };
  page.XMLHttpRequest.prototype.send = function () {
    try {
      const request = requests.get(this);
      if (request) remember(request.url, request.headers);
    } catch {
      // Never get in the way of the website
    }
    return send.apply(this, arguments);
  };

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function load(path, options = {}) {
    for (let attempt = 1; ; attempt++) {
      const response = await originalFetch.call(page, `${session.prefix}${path}`, {
        ...options,
        credentials: 'include',
        headers: {
          ...session.headers,
          'klarna-correlation-id': crypto.randomUUID(),
          ...(options.body && { 'content-type': 'application/json' }),
        },
      });
      if (response.ok) return response.json();
      const mayRecover = response.status === 429 || response.status >= 500;
      if (!mayRecover || attempt === 3) throw new Error(`HTTP ${response.status}`);
      await wait(attempt * 2000);
    }
  }

  const toLocalDate = (timestamp) => {
    const date = new Date(timestamp);
    const pad = (number) => String(number).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  };

  function createStatus() {
    const box = document.createElement('div');
    box.setAttribute('role', 'status');
    box.style.cssText =
      'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:14px 18px;max-width:340px;' +
      'border-radius:10px;background:#0b051d;color:#fff;font:14px/1.4 system-ui,sans-serif;' +
      'box-shadow:0 4px 18px rgba(0,0,0,.35)';
    document.body.append(box);
    return {
      show: (text) => (box.textContent = text),
      close: (delay) => setTimeout(() => box.remove(), delay),
    };
  }

  function download(name, extension, type, content, year) {
    const blob = new Blob([content], { type });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    const today = toLocalDate(Date.now());
    link.download = `${name}-${year ? `${year}-exported-` : ''}${today}.${extension}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }

  async function loadAccount(id) {
    const nodes = [];
    let account;
    let after;
    do {
      const { data } = await load('consumer_banking_bff/v1/graphql/transactions/', {
        method: 'POST',
        body: JSON.stringify({
          operationName: 'GetTransactions',
          query: TRANSACTIONS_QUERY,
          variables: { id, first: TRANSACTIONS_PER_PAGE, after },
        }),
      });
      account = data?.account;
      if (!account?.transactionConnection) throw new Error('An account could not be read.');
      const { edges, pageInfo } = account.transactionConnection;
      nodes.push(...edges.map((edge) => edge.node));
      after = pageInfo.hasNextPage ? pageInfo.endCursor : undefined;
      await wait(PAUSE_MS);
    } while (after);
    return { id, isMain: account.__typename === 'CurrentAccount', ...account, nodes };
  }

  async function loadSavingsAccounts() {
    const { pools = [] } = await load('consumer_banking_smart_savings_bff/v1/pools-overview');
    const accounts = [];
    for (const { accountId } of pools) accounts.push(await loadAccount(accountId));

    // The current account is only known from transfers to and from it
    const main = accounts
      .flatMap((account) => account.nodes)
      .find((node) => node.otherParty?.__typename === 'CurrentAccount');
    if (main) accounts.push(await loadAccount(main.otherParty.id));
    return accounts;
  }

  async function readSavings(year, status) {
    status.show('Klarna export: reading the savings accounts …');
    const accounts = await loadSavingsAccounts().catch((error) => {
      if (!/HTTP 40[13]/.test(error.message)) throw error;
      throw new Error('Please confirm your identity under “Karten & Konten” and try again.');
    });

    const excludedIbans = ibanInput.value.split(/[,;]/).filter((iban) => iban.trim());
    const from = fromInput.value;
    const rows = buildSavingsRows(accounts, { year, from, excludedIbans, toLocalDate });
    if (rows.length === 0) throw new Error('No transactions found in this period.');
    return { rows, summary: `${rows.length} transactions of ${accounts.length} accounts` };
  }

  async function exportSavings(year, status) {
    const { rows, summary } = await readSavings(year, status);
    download('klarna-savings', 'csv', 'text/csv', toCsv(rows), year);
    return `${summary} saved.`;
  }

  async function sendSavings(year, status) {
    const { rows, summary } = await readSavings(year, status);
    sendToToolbox('klarna-savings.csv', toCsv(rows));
    return `${summary} handed over to the toolbox.`;
  }

  async function exportPurchases(year, status) {
    status.show('Klarna export: reading the payment history …');
    const completed = await load(`${FEATURE}/manage-payments/v1/completed`, {
      method: 'POST',
      body: '{}',
    });
    const active = await load(`${FEATURE}/manage-payments/v1/active`);
    const groups = filterByYear(groupPayments(completed, active), year);
    if (groups.length === 0) throw new Error(`No payments found${year ? ` in ${year}` : ''}.`);

    const purchases = [];
    const failed = [];
    for (const [index, group] of groups.entries()) {
      status.show(`Klarna export: purchase ${index + 1} of ${groups.length} …`);
      const query = new URLSearchParams({ source: 'internal' });
      if (group.captureKrn) query.set('captureKrn', group.captureKrn);
      try {
        const detail = await load(
          `${FEATURE}/transaction-detail/v2/${encodeURIComponent(group.transactionKrn)}/initial-data?${query}`
        );
        purchases.push(buildPurchase(group, detail, toLocalDate));
      } catch (error) {
        failed.push({ id: group.transactionKrn, merchant: group.merchant, error: error.message });
      }
      await wait(PAUSE_MS);
    }

    const data = {
      format: 'klarna-purchases',
      version: 1,
      exportedAt: new Date().toISOString(),
      year: year ? Number(year) : null,
      historyComplete: completed.is_complete !== false,
      purchases,
      failed,
    };
    download('klarna-purchases', 'json', 'application/json', JSON.stringify(data, null, 2), year);
    return (
      `${purchases.length} purchases saved` +
      (failed.length ? `, ${failed.length} could not be read.` : '.')
    );
  }

  async function run(year, exporter) {
    const status = createStatus();
    try {
      if (!session) {
        throw new Error('Please log in to Klarna, reload this page and try again.');
      }
      status.show(`Klarna export: ${await exporter(year, status)}`);
      status.close(10_000);
    } catch (error) {
      status.show(`Klarna export failed: ${error.message}`);
      status.close(15_000);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Starting the export: from the Tampermonkey menu, or with the button on the pages of
  // payments and accounts
  // ---------------------------------------------------------------------------------------------

  const YEARS_OFFERED = 10;

  const panel = document.createElement('div');
  panel.style.cssText =
    'position:fixed;left:16px;bottom:16px;z-index:2147483646;display:flex;gap:8px;padding:8px;' +
    'border-radius:12px;background:#0b051d;color:#fff;font:14px/1.2 system-ui,sans-serif;' +
    'box-shadow:0 2px 10px rgba(0,0,0,.3)';

  const controlStyle =
    'padding:8px 12px;border:0;border-radius:8px;background:#fff;color:#0b051d;font:inherit;' +
    'cursor:pointer';

  const yearSelect = document.createElement('select');
  yearSelect.style.cssText = controlStyle;
  yearSelect.setAttribute('aria-label', 'Year of payment');
  yearSelect.append(new Option('All years', ''));
  const currentYear = new Date().getFullYear();
  for (let year = currentYear; year > currentYear - YEARS_OFFERED; year--) {
    yearSelect.append(new Option(String(year), String(year)));
  }

  const purchasesButton = createButton('Export purchases (JSON)', exportPurchases);
  const savingsButtons = [
    ...(TOOLBOX_URL ? [createButton('Send savings to toolbox', sendSavings)] : []),
    createButton('Export savings (CSV)', exportSavings),
  ];

  const fromInput = document.createElement('input');
  fromInput.type = 'date';
  fromInput.style.cssText = controlStyle;
  fromInput.title = 'Leave out transactions before this day';
  fromInput.setAttribute('aria-label', fromInput.title);

  const ibanInput = document.createElement('input');
  ibanInput.style.cssText = `${controlStyle};width:260px;cursor:text`;
  ibanInput.placeholder = 'Leave out transfers with IBAN(s)';
  ibanInput.title =
    'Accounts whose own statements you import as well. Their transfers would appear twice.';
  ibanInput.value = GM_getValue('excludedIbans', '');
  ibanInput.addEventListener('change', () => GM_setValue('excludedIbans', ibanInput.value));

  function createButton(label, exporter) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = `${controlStyle};font-weight:600`;
    button.addEventListener('click', () => start(exporter));
    return button;
  }

  async function start(exporter) {
    if (running) return;
    running = true;
    const controls = [yearSelect, fromInput, ibanInput, purchasesButton, ...savingsButtons];
    for (const control of controls) control.disabled = true;
    await run(yearSelect.value, exporter);
    for (const control of controls) control.disabled = false;
    running = false;
  }

  // The website changes pages without loading them anew
  let shownPage = null;
  setInterval(() => {
    const page = location.pathname.match(/^\/(manage-payments|wallet-home)/)?.[1] ?? null;
    if (page === shownPage && (!page || panel.isConnected)) return;
    shownPage = page;
    panel.remove();
    if (!page) return;
    panel.replaceChildren(
      yearSelect,
      ...(page === 'manage-payments'
        ? [purchasesButton]
        : [fromInput, ibanInput, ...savingsButtons])
    );
    document.body?.append(panel);
  }, 1000);

  GM_registerMenuCommand('Export purchases (JSON)', () => start(exportPurchases));
  if (TOOLBOX_URL) GM_registerMenuCommand('Send savings to toolbox', () => start(sendSavings));
  GM_registerMenuCommand('Export savings (CSV)', () => start(exportSavings));
})();
