import type { PayPalTransaction } from '../../shared/types/app.js';
import type { Purchase, PurchaseProvider } from '../../shared/types/purchases.js';
import { isFunding, linkPayPalPayments, parsePayPalAmount, toIsoDate } from './paypalPayments.js';

export const PAYPAL: PurchaseProvider = {
  name: 'PayPal',
  keywords: ['paypal', 'pp.', 'pp *'],
  listsRefunds: true,
  includeOwnAccount: true,
};

// German to English field mapping for CSV headers
const CSV_HEADER_MAP: Record<string, keyof PayPalTransaction> = {
  Datum: 'date',
  Uhrzeit: 'time',
  Zeitzone: 'timezone',
  Name: 'name',
  Typ: 'type',
  Status: 'status',
  Währung: 'currency',
  Brutto: 'gross',
  Gebühr: 'fee',
  Netto: 'net',
  'Absender E-Mail-Adresse': 'senderEmail',
  'Empfänger E-Mail-Adresse': 'recipientEmail',
  Transaktionscode: 'transactionCode',
  'Status Gegenpartei': 'counterpartyStatus',
  Lieferadresse: 'shippingAddress',
  'Adress-Status': 'addressStatus',
  Artikelbezeichnung: 'itemDescription',
  Artikelnummer: 'itemNumber',
  'Versand- und Bearbeitungsgebühr': 'shippingAndHandlingFee',
  Versicherungsbetrag: 'insuranceAmount',
  Umsatzsteuer: 'salesTax',
  'Option 1 Name': 'option1Name',
  'Option 1 Wert': 'option1Value',
  'Option 2 Name': 'option2Name',
  'Option 2 Wert': 'option2Value',
  'Auktions-Site': 'auctionSite',
  'Käufer-ID': 'buyerId',
  'Artikel-URL': 'itemUrl',
  Enddatum: 'endDate',
  'Vorgangs-Nr.': 'caseNumber',
  'Zugehöriger Transaktionscode': 'relatedTransactionCode',
  Rechnungsnummer: 'invoiceNumber',
  Zollnummer: 'customsNumber',
  Anzahl: 'quantity',
  Empfangsnummer: 'receiptNumber',
  Guthaben: 'balance',
  'Adresszeile 1': 'addressLine1',
  Adresszusatz: 'addressLine2',
  Ort: 'city',
  Bundesland: 'state',
  PLZ: 'postalCode',
  Land: 'country',
  Telefon: 'phone',
  Betreff: 'subject',
  Hinweis: 'note',
  Zahlungsquelle: 'paymentSource',
  Kartentyp: 'cardType',
  Transaktionsereigniscode: 'transactionEventCode',
  'Zahlungsverfolgungs-ID': 'paymentTrackingId',
  Bankreferenz: 'bankReference',
  'Ländercode des Käufers': 'buyerCountryCode',
  Artikeldetails: 'itemDetails',
  Gutscheine: 'coupons',
  Sonderangebote: 'specialOffers',
  Kundenkartennummer: 'customerCardNumber',
  Autorisierungsstatus: 'authorizationStatus',
  'Anspruch auf Verkäuferschutz': 'sellerProtectionEligibility',
  Ländervorwahl: 'countryDialingCode',
  'Auswirkung auf Guthaben': 'balanceImpact',
  'E-Börse des Käufers': 'buyerEWallet',
  'Anmerkung 1': 'note1',
  'Anmerkung 2': 'note2',
  Bestellnummer: 'orderNumber',
  Kundenreferenznummer: 'customerReferenceNumber',
  'Payflow-Transaktionscode (PNREF)': 'payflowTransactionCode',
  Trinkgeld: 'tip',
  Rabatt: 'discount',
  'Verkäufer-ID': 'sellerId',
  Risikofilter: 'riskFilter',
  'Transaktionsgebühr für Ratenzahlungen': 'installmentTransactionFee',
  'Zusatzgebühr für Null-Prozent-Finanzierung': 'zeroPercentFinancingFee',
  Zahlungsziel: 'paymentTerm',
  'Art des Kreditangebots': 'creditOfferType',
  'Ursprüngliche Rechnungsnummer': 'originalInvoiceNumber',
  'Unterart der Zahlungsquelle': 'paymentSourceSubtype',
  Kampagnengebühr: 'campaignFee',
  'Name der Kampagne': 'campaignName',
  Kampagnenrabatt: 'campaignDiscount',
  'Währung des Kampagnenrabatts': 'campaignDiscountCurrency',
  Ablehnungscode: 'rejectionCode',
  'Fastlane-Checkout-Transaktion': 'fastlaneCheckoutTransaction',
  Prämienpunkte: 'rewardPoints',
};

/** Whether this is a PayPal activity report. Only German exports are supported. */
export function isPayPalExport(content: string): boolean {
  const header = content.slice(0, content.search(/\r?\n/));
  return ['Brutto', 'Transaktionscode'].every((name) => header.includes(name));
}

/** Read a PayPal activity report (CSV) */
export function parsePayPalExport(csvContent: string): Purchase[] {
  return parsePayPalRows(csvContent.replace(/^\uFEFF/, '')).map(toPurchase);
}

function toPurchase(row: PayPalTransaction): Purchase {
  const money = (amount: number) => (amount ? `${amount.toFixed(2)} ${row.currency}` : '');
  const details: Array<[string, string]> = [
    ['Time', row.time],
    ['Type', row.type],
    ['Recipient', row.recipientEmail],
    ['Fee', money(row.fee)],
    ['Subject', row.subject],
    ['Note', row.note],
    ['Invoice', row.invoiceNumber],
    ['Order', row.orderNumber],
  ];
  const date = toIsoDate(row.date);

  return {
    provider: PAYPAL.name,
    id: row.transactionCode || [date, row.time, row.name, row.gross.toFixed(2)].join(' '),
    merchant: row.name,
    date,
    // A payment without its purchase is seen from the bank, all other rows from PayPal
    total: isFunding(row) ? row.gross : -row.gross,
    currency: row.currency,
    references: [row.transactionCode, row.bankReference].filter(Boolean),
    items: row.itemDescription
      ? [{ name: row.itemDescription, ...(row.quantity > 0 && { quantity: row.quantity }) }]
      : [],
    ...(row.payments && { payments: row.payments }),
    details: details.filter(([, value]) => value).map(([label, value]) => ({ label, value })),
  };
}

/**
 * Rows of the export with the payments they were funded with
 */
export function parsePayPalRows(csvContent: string): PayPalTransaction[] {
  const lines = parseCSVLines(csvContent);
  if (lines.length < 2) {
    throw new Error('Invalid PayPal CSV: no data rows found');
  }

  const headers = lines[0];
  const mappedHeaders = headers.map((h) => CSV_HEADER_MAP[h.trim()] || h.trim());

  const rows: PayPalTransaction[] = [];

  for (let i = 1; i < lines.length; i++) {
    const values = lines[i];
    if (values.length !== headers.length) continue;

    const transaction = createEmptyTransaction() as unknown as Record<string, unknown>;

    for (let j = 0; j < mappedHeaders.length; j++) {
      const key = mappedHeaders[j] as keyof PayPalTransaction;
      const value = values[j]?.trim() || '';

      // Parse numeric fields
      if (
        [
          'gross',
          'fee',
          'net',
          'shippingAndHandlingFee',
          'insuranceAmount',
          'salesTax',
          'quantity',
          'balance',
          'tip',
          'discount',
          'installmentTransactionFee',
          'zeroPercentFinancingFee',
          'campaignFee',
          'campaignDiscount',
        ].includes(key)
      ) {
        transaction[key] = parsePayPalAmount(value);
      } else {
        transaction[key] = value;
      }
    }

    rows.push(transaction as unknown as PayPalTransaction);
  }

  return linkPayPalPayments(rows);
}

/**
 * Parse CSV lines handling quoted fields
 */
function parseCSVLines(csvContent: string): string[][] {
  const lines: string[][] = [];
  let currentLine: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < csvContent.length; i++) {
    const char = csvContent[i];
    const nextChar = csvContent[i + 1];

    if (char === '"') {
      if (inQuotes && nextChar === '"') {
        // Escaped quote
        currentField += '"';
        i++;
      } else {
        // Toggle quote state
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      currentLine.push(currentField);
      currentField = '';
    } else if ((char === '\n' || (char === '\r' && nextChar === '\n')) && !inQuotes) {
      currentLine.push(currentField);
      if (currentLine.some((f) => f.trim())) {
        lines.push(currentLine);
      }
      currentLine = [];
      currentField = '';
      if (char === '\r') i++; // Skip \n in \r\n
    } else if (char !== '\r') {
      currentField += char;
    }
  }

  // Handle last line
  if (currentField || currentLine.length > 0) {
    currentLine.push(currentField);
    if (currentLine.some((f) => f.trim())) {
      lines.push(currentLine);
    }
  }

  return lines;
}

/**
 * Create an empty PayPal transaction with default values
 */
function createEmptyTransaction(): PayPalTransaction {
  return {
    date: '',
    time: '',
    timezone: '',
    name: '',
    type: '',
    status: '',
    currency: '',
    gross: 0,
    fee: 0,
    net: 0,
    senderEmail: '',
    recipientEmail: '',
    transactionCode: '',
    counterpartyStatus: '',
    relatedTransactionCode: '',
    invoiceNumber: '',
    receiptNumber: '',
    shippingAddress: '',
    addressStatus: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    postalCode: '',
    country: '',
    phone: '',
    itemDescription: '',
    itemNumber: '',
    shippingAndHandlingFee: 0,
    insuranceAmount: 0,
    salesTax: 0,
    quantity: 0,
    itemUrl: '',
    itemDetails: '',
    option1Name: '',
    option1Value: '',
    option2Name: '',
    option2Value: '',
    auctionSite: '',
    buyerId: '',
    endDate: '',
    caseNumber: '',
    customsNumber: '',
    orderNumber: '',
    customerReferenceNumber: '',
    payflowTransactionCode: '',
    originalInvoiceNumber: '',
    balance: 0,
    balanceImpact: '',
    subject: '',
    note: '',
    note1: '',
    note2: '',
    paymentSource: '',
    paymentSourceSubtype: '',
    cardType: '',
    transactionEventCode: '',
    paymentTrackingId: '',
    bankReference: '',
    buyerCountryCode: '',
    countryDialingCode: '',
    buyerEWallet: '',
    coupons: '',
    specialOffers: '',
    tip: 0,
    discount: 0,
    customerCardNumber: '',
    authorizationStatus: '',
    sellerProtectionEligibility: '',
    sellerId: '',
    riskFilter: '',
    installmentTransactionFee: 0,
    zeroPercentFinancingFee: 0,
    paymentTerm: '',
    creditOfferType: '',
    campaignFee: 0,
    campaignName: '',
    campaignDiscount: 0,
    campaignDiscountCurrency: '',
    rejectionCode: '',
    fastlaneCheckoutTransaction: '',
    rewardPoints: '',
  };
}
