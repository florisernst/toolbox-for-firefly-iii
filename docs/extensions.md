# Extensions

Extensions are files that add support for a bank or shop without changing the toolbox. The server reads them from the directory `data/extensions` (see `EXTENSIONS_DIR` in the [configuration](../README.md#additional-options)). In Docker, the [compose.yaml](../compose.yaml) keeps `data/` in a volume.

There are two ways to install one:

- Put the file into the directory. It is used right away, without a restart.
- Upload it on the **Settings** page. This is only possible if a login is required, because extensions decide what is imported, and user scripts run on the websites of banks.

The Settings page lists all installed extensions and shows what is wrong with those that cannot be used.

## Import profiles

File name: `<name>.profile.json`

With an import profile, the CSV Importer recognizes the file of a bank by itself, checks it and assigns all columns. A profile is a saved configuration of the CSV Importer with the additional section `source`. Profiles contain no program code of their own, except for the "Custom script" blocks that any configuration can have. Install only profiles you trust.

### Create one

1. Remove the lines above the column names from an export of your bank, load it in the CSV Importer, and assign the columns.
2. Save the configuration and rename it to `<name>.profile.json`.
3. Add the section `source`. The importer then takes the original file.

### Example

```json
{
  "name": "Example Bank credit card",
  "description": "Statements of the Example Bank (CSV)",
  "source": {
    "detect": ["Example Bank", "Date;Text;Amount"],
    "delimiter": ";",
    "decimalSeparator": ",",
    "header": "Date;",
    "rows": { "column": "Date", "matches": "^\\d" },
    "total": { "label": "Total:", "column": "Amount" },
    "columns": [
      { "type": "account", "name": "Card", "role": "ccAsset", "number": "\\*+(\\d{4})" },
      { "type": "payee", "name": "Payee", "from": "Text", "pattern": "^(.*?),", "amount": "Amount" },
      { "type": "id", "name": "ID", "prefix": "example-", "columns": ["Date", "Text", "Amount"] }
    ]
  },
  "swimlanes": [
    {
      "id": "external_id",
      "targetColumn": "external_id",
      "enabled": true,
      "blocks": [{ "id": "1", "type": "column", "sourceColumn": "ID" }]
    }
  ]
}
```

### The section `source`

| Field | Description | Default |
|-------|-------------|---------|
| `detect` | Texts that all have to occur in the file | required |
| `header` | Start of the line with the column names. Lines above are left out. | required |
| `delimiter` | Character between the columns | `,` |
| `quoteChar` | Character around texts | `"` |
| `decimalSeparator` | `.` or `,`, for `total` and `payee` | `.` |
| `rows` | Keep only rows where `column` matches the regular expression `matches` | all rows |
| `total` | The row starting with `label` contains the sum of `column`. The import stops if the transactions do not add up to it. | no check |
| `columns` | Additional columns, see below | none |

If several columns have the same name, the second one is called `Name (2)`, the third one `Name (3)`. The blocks in `swimlanes` can use the columns of the file and the additional ones.

### Additional columns

These values need Firefly III or the whole file, so the blocks of the importer cannot provide them.

**`account`**: the name of the own account the file belongs to. It is the only account with this `role` (`defaultAsset`, `sharedAsset`, `savingAsset`, `ccAsset` or `cashWalletAsset`). The group in the regular expression `number` is the end of the account number in the file. If there are several accounts, the one with this account number in Firefly III is taken.

**`payee`**: the other side of the transaction. The group in the regular expression `pattern` is the name within the column `from`. If Firefly III has an account with this name, or one that differs only in a number at the end or in a cut off name, its name is used. `aliases` replaces names that say little: `[{ "matches": "^AMZN", "name": "Amazon" }]`. The sign of the column `amount` decides between expense accounts (negative) and revenue accounts (positive). Upper and lower case do not matter.

**`id`**: a value that is the same each time the file is imported, made of `prefix` and `columns`. Equal rows are numbered. Assign it to `external_id`, and **Skip duplicates** leaves out what was imported before, even if statements overlap. Do not change `prefix` and `columns` later, otherwise the IDs change too.

## User scripts

File name: `<name>.user.js`

Some banks and shops offer no usable export. A user script adds one to their website, where you are logged in yourself. It runs in a user script manager such as [Tampermonkey](https://www.tampermonkey.net), and passes the file on to the toolbox.

> [!WARNING]
> A user script sees everything on the websites it runs on. The Settings page lists these websites. Install only scripts you have read or whose author you trust. This also applies to new versions: the user script manager fetches them from the toolbox by itself, so protect the extensions directory accordingly.

### Install one

1. Install the user script manager. Chrome may also need **Allow User Scripts** switched on in the details of the extension.
2. Add the file to the extensions. It then appears on the Settings page, and on the page that reads its files: CSV Importer or Payment Service Providers.
3. Click its button there and confirm in the user script manager.

`APP_URL` or `CORS_ORIGINS` has to contain the address you open the toolbox with. Otherwise the script can only save files. The toolbox delivers scripts without a login, because user script managers do not have one, so do not write passwords or other private data into a script.

### Write one

The header needs `@name`, `@version` and `@match`. Raise `@version` with every change, otherwise installed scripts are not updated.

`@toolbox` says what the script makes, so that it is offered on the right page. Use two lines if it makes both. A script without it is offered on both pages.

```js
// @toolbox      csv
// @toolbox      purchases
```

When the toolbox delivers a script, it adds `@updateURL` and `@downloadURL`, and a `@match` for its own pages. It also writes its address into this line, which has to look exactly like this:

```js
const TOOLBOX_URL = '';
```

To pass a file on to the toolbox:

1. On the website, store the file with `GM_setValue` and open the page of the toolbox.
2. There, wait for its message. The page sends it with `window.postMessage`.
3. Answer with the file.

| Page | Path | Message of the page | Answer |
|------|------|---------------------|--------|
| CSV Importer | `/converter` | `{ type: 'csv-importer-ready' }` | `{ type: 'csv-import', name: 'loans.csv', csv: '...' }` |
| Payment Service Providers | `/purchases` | `{ type: 'purchase-extender-ready' }` | `{ type: 'purchases-import', name: 'purchases.json', purchases: '...' }` |

`purchases` is the text of a [purchase file](#purchase-files).

The CSV Importer assigns all columns if an [import profile](#import-profiles) recognizes the file, or if its columns are named like the fields of the importer (`type`, `date`, `amount`, `description`, `source_name`, `destination_name`, `external_id` and so on). The transactions are only shown. You start the import yourself.

## Purchase files

The page [Payment Service Providers](../README.md#payment-service-providers) reads purchases of any payment service or shop from a JSON file, for example one written by a user script. These files are uploaded on its page and not installed.

```json
{
  "format": "purchases",
  "version": 1,
  "provider": {
    "name": "PayLater",
    "keywords": ["paylater"],
    "referencePattern": "(?<!\\d)\\d{13}(?!\\d)",
    "paymentDates": "approximate"
  },
  "purchases": [
    {
      "id": "1000000000001",
      "merchant": "Example Shop",
      "date": "2030-01-31",
      "total": 45.0,
      "currency": "EUR",
      "references": ["1000000000001"],
      "items": [
        { "name": "Blue lamp", "quantity": 2, "amount": 40.05 },
        { "name": "Red chair", "amount": 30.0, "returned": true }
      ],
      "shipping": 4.95,
      "returns": -30.0,
      "payments": [
        { "date": "2030-02-14", "amount": 22.5 },
        { "date": "2030-03-14", "amount": 22.5, "open": true }
      ],
      "details": [{ "label": "Order", "value": "A-1" }]
    }
  ]
}
```

### `provider`

| Field | Description |
|-------|-------------|
| `name` | Shown to the user and used for the tag `Toolbox for FFIII: <name> Extender` |
| `keywords` | A transaction belongs to the provider if its description, or the account on the other side, contains one of these texts |
| `referencePattern` | Regular expression for payment references, if they have a fixed form. References are then also searched in the notes, and transactions with an unknown one are not matched by amount. |
| `paymentDates` | `exact` (default): the bank books a payment up to 10 days after the listed date. With several options, the closest date wins. `approximate`: the dates differ by up to 14 days in both directions, so a payment is matched only if there is no other option. |
| `listsRefunds` | `true` if refunds are listed as payments with a negative amount. Otherwise the shop of a refund is that of the only earlier payment with the same amount. |
| `includeOwnAccount` | `true` if transactions of an own account in Firefly III named like the provider belong to it, too |

### `purchases`

Required are `id` (unique within the provider), `merchant`, `total` and `currency`. The more you know, the better the match:

- `references`: texts that the bank statement contains for exactly this purchase, at least 6 characters long. This is the most reliable way.
- `payments`: date and amount as they appear on the bank statement. `open` marks payments that are still due, `currency` is only needed if it differs from that of the purchase.
- Without both, a transaction needs the same total, the name of the shop, and a date at most 3 days apart.

All dates have the form `YYYY-MM-DD`. `amount` of an item is for all pieces together. `discount` and `returns` are negative. `details` are added to the notes as they are.
