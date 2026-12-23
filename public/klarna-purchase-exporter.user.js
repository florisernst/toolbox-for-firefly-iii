// ==UserScript==
// @name         Klarna Purchase Exporter
// @namespace    klarna-purchase-exporter
// @version      1.1.0
// @description  Saves your own Klarna purchases and payments as a JSON file. Not affiliated with Klarna.
// @match        https://app.klarna.com/*
// @run-at       document-start
// @noframes
// @sandbox      raw
// @grant        unsafeWindow
// @grant        GM_registerMenuCommand
// ==/UserScript==

// Raise @version with every change, otherwise installed scripts are not updated.
/* global module, unsafeWindow, GM_registerMenuCommand */

/**
 * Repeats the read requests that the Klarna website itself makes, with the headers of the
 * website. These include the login, which stays in the page and is not part of the file.
 */
(function () {
  'use strict';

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

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { groupPayments, filterByYear, buildPurchase, parseAmountText };
    return;
  }

  // ---------------------------------------------------------------------------------------------
  // Reading from the website
  // ---------------------------------------------------------------------------------------------

  const page = unsafeWindow;
  const FEATURE = 'post_purchase_bff/post-purchase/feature';
  const PAUSE_MS = 250;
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
      const response = await originalFetch.call(page, `${session.prefix}${FEATURE}/${path}`, {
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

  function download(data, year) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `klarna-purchases-${year ? `${year}-exported-` : ''}${toLocalDate(Date.now())}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  }

  async function run(year) {
    const status = createStatus();
    try {
      if (!session) {
        throw new Error('Please log in to Klarna, reload this page and try again.');
      }
      status.show('Klarna export: reading the payment history …');
      const completed = await load('manage-payments/v1/completed', { method: 'POST', body: '{}' });
      const active = await load('manage-payments/v1/active');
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
            `transaction-detail/v2/${encodeURIComponent(group.transactionKrn)}/initial-data?${query}`
          );
          purchases.push(buildPurchase(group, detail, toLocalDate));
        } catch (error) {
          failed.push({ id: group.transactionKrn, merchant: group.merchant, error: error.message });
        }
        await wait(PAUSE_MS);
      }

      download(
        {
          format: 'klarna-purchases',
          version: 1,
          exportedAt: new Date().toISOString(),
          year: year ? Number(year) : null,
          historyComplete: completed.is_complete !== false,
          purchases,
          failed,
        },
        year
      );
      status.show(
        `Klarna export: ${purchases.length} purchases saved` +
          (failed.length ? `, ${failed.length} could not be read.` : '.')
      );
      status.close(10_000);
    } catch (error) {
      status.show(`Klarna export failed: ${error.message}`);
      status.close(15_000);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Starting the export: from the Tampermonkey menu, or with the button on the payments pages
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

  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Export purchases (JSON)';
  button.style.cssText = `${controlStyle};font-weight:600`;
  button.addEventListener('click', start);
  panel.append(yearSelect, button);

  async function start() {
    if (running) return;
    running = true;
    button.disabled = yearSelect.disabled = true;
    await run(yearSelect.value);
    button.disabled = yearSelect.disabled = false;
    running = false;
  }

  // The website changes pages without loading them anew
  setInterval(() => {
    const isPayments = location.pathname.startsWith('/manage-payments');
    if (isPayments && !panel.isConnected) document.body?.append(panel);
    if (!isPayments && panel.isConnected) panel.remove();
  }, 1000);

  GM_registerMenuCommand('Export purchases (JSON)', start);
})();
