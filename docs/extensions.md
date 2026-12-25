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

Some banks and shops offer no usable export. A user script adds one to their website, where you are logged in yourself. It runs in a user script manager such as [Tampermonkey](https://www.tampermonkey.net), and passes the transactions on to the CSV Importer.

> [!WARNING]
> A user script sees everything on the websites it runs on. The Settings page lists these websites. Install only scripts you have read or whose author you trust. This also applies to new versions: the user script manager fetches them from the toolbox by itself, so protect the extensions directory accordingly.

### Install one

1. Install the user script manager. Chrome may also need **Allow User Scripts** switched on in the details of the extension.
2. Add the file to the extensions. It then appears on the Settings and CSV Importer pages.
3. Click its button there and confirm in the user script manager.

`APP_URL` or `CORS_ORIGINS` has to contain the address you open the toolbox with. Otherwise the script can only save files. The toolbox delivers scripts without a login, because user script managers do not have one, so do not write passwords or other private data into a script.

### Write one

The header needs `@name`, `@version` and `@match`. Raise `@version` with every change, otherwise installed scripts are not updated.

When the toolbox delivers a script, it adds `@updateURL` and `@downloadURL`, and a `@match` for its own pages. It also writes its address into this line, which has to look exactly like this:

```js
const TOOLBOX_URL = '';
```

To pass a file on to the CSV Importer:

1. On the website, store the file with `GM_setValue` and open `${TOOLBOX_URL}/converter`.
2. There, wait for the message `{ type: 'csv-importer-ready' }`. The importer sends it with `window.postMessage`.
3. Answer with `{ type: 'csv-import', name: 'loans.csv', csv: '...' }`.

The importer assigns all columns if an [import profile](#import-profiles) recognizes the file, or if its columns are named like the fields of the importer (`type`, `date`, `amount`, `description`, `source_name`, `destination_name`, `external_id` and so on). The transactions are only shown. You start the import yourself.
