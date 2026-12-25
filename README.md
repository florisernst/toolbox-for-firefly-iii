<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/logo.png">
  <source media="(prefers-color-scheme: light)" srcset="public/logo_light_mode.png">
  <img alt="Toolbox for Firefly III" src="public/logo.png" width="80">
</picture>

# Toolbox for Firefly III

[![License: Unlicense](https://img.shields.io/badge/License-Unlicense-blue.svg)](LICENSE)
[![Docker](https://img.shields.io/badge/Docker-available-2496ED?logo=docker&logoColor=white)](https://github.com/taker218/toolbox-for-firefly-iii/pkgs/container/toolbox-for-firefly-iii)
[![Node.js](https://img.shields.io/badge/Node.js-20+-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Vue 3](https://img.shields.io/badge/Vue-3-4FC08D?logo=vue.js&logoColor=white)](https://vuejs.org/)

Web automation suite for [Firefly III](https://firefly-iii.org). Includes tools for duplicate detection, subscription analysis, AI-powered categorization, bank imports and transaction enrichment via Amazon, PayPal and Klarna exports.

> [!WARNING]
> **AI-Generated Code Disclosure**
>
> This project was implemented entirely by AI coding tools (Claude, Gemini, ChatGPT). The only exception is the logo, which was manually created because AI still sucks at creating logos. While a professional developer supervised the decision-making process, no credit or responsibility is taken for the code itself. Please exercise caution when using this software with your financial data in any environments you do not fully control or trust.

![Dashboard Screenshot](docs/images/dashboard.png)

---

## Table of Contents

- [Toolbox for Firefly III](#toolbox-for-firefly-iii)
  - [Table of Contents](#table-of-contents)
  - [Features](#features)
    - [Duplicate Finder](#duplicate-finder)
    - [Subscription Finder](#subscription-finder)
    - [Link Finder](#link-finder)
    - [AI Category Suggestions](#ai-category-suggestions)
    - [AI Tag Suggestions](#ai-tag-suggestions)
    - [Amazon Order Extender](#amazon-order-extender)
    - [PayPal Extender](#paypal-extender)
    - [Klarna Extender](#klarna-extender)
    - [CSV Importer](#csv-importer)
    - [FinTS Importer](#fints-importer)
  - [Installation](#installation)
    - [Docker (Recommended)](#docker-recommended)
    - [Manual Installation](#manual-installation)
  - [Configuration](#configuration)
    - [Core Settings](#core-settings)
    - [Authentication](#authentication)
    - [AI Providers](#ai-providers)
    - [Additional Options](#additional-options)
  - [Deployment](#deployment)
    - [Reverse Proxy Setup](#reverse-proxy-setup)
    - [Security Recommendations](#security-recommendations)
  - [Troubleshooting](#troubleshooting)
  - [Contributing](#contributing)
  - [License](#license)

---

## Features

### Duplicate Finder

Identifies potential duplicates by comparing amounts, dates, and descriptions. Grouping is based on a multi-factor confidence score. Review matches and link them directly in Firefly III.

### Subscription Finder

Detects recurring payment patterns (weekly, monthly, quarterly, annual) based on amounts, merchants, and timing. Convert detected patterns into Firefly III recurring transactions.

### Link Finder

Finds related transactions and links them in Firefly III (shown as "Find Relations" in the UI). Detects refunds, including partial refunds, by matching later deposits from the same counterparty against earlier withdrawals, reimbursements of expenses by a different counterparty (e.g. an employer) based on an exact, distinctive amount or a reimbursement keyword, payments funded by a transfer into the paying account up to 10 days before or after (e.g. a manually kept PayPal account topped up from the checking account, or savings moved ahead of an annual payment; same amount, or a similar amount if the transfer description names the payment; link type "Paid"), and transactions sharing a reference (SEPA end-to-end ID, external ID, Amazon order number, PayPal transaction ID or invoice number). Existing links are used as patterns: transactions following the same counterparties, amounts and timing (e.g. a monthly subscription shared with others) are suggested automatically. Pairs can also be linked manually. Already linked pairs are skipped; the link type can be changed per match before linking.

### AI Category Suggestions

Suggests categories for uncategorized transactions using OpenAI or Ollama. Matching is done against existing Firefly III categories with confidence scoring and bulk application. The notes of a category in Firefly III are passed to the model as its intended meaning, so use them to describe what belongs there.

### AI Tag Suggestions

Recommends tags for transactions based on description analysis and your existing tag library.

### Amazon Order Extender

Enriches transactions with Amazon order details (item names, IDs). Requires JSON export from the [Order History Exporter for Amazon](https://github.com/xenolphthalein/order-history-exporter-for-amazon) extension. Matches the payments listed for each order, including combined and partial payments and refunds. Orders without payment details are matched by total and date, so enable the transaction details option when exporting.

### PayPal Extender

Adds merchant names, emails, and transaction IDs to Firefly III transactions using PayPal CSV activity exports. Matches the amount charged to the card or bank account, so purchases in foreign currencies or partly paid from the PayPal balance are found too, as well as refunds.

Only German exports are supported. Choose all transactions ("Alle Transaktionen") when downloading the report, as the card and bank payments are listed in their own rows.

### Klarna Extender

Adds shop, items, returns and order numbers to payments made to Klarna. It reads two kinds of files, which can be combined and uploaded several at once:

- **JSON export of the Klarna website**, made with the included user script. It covers all purchases of a Klarna account, including instalments and card payments.
- **Saved payment emails from Klarna** (`.eml`, or `.msg` from Outlook; German emails only). Forwarded emails work too, which covers purchases of other people.

#### Set up the export (once per browser)

1. Install [Tampermonkey](https://www.tampermonkey.net). Chrome may also need **Allow User Scripts** switched on in the details of the extension.
2. Open the Klarna Extender in the toolbox, click **Install user script** and confirm in Tampermonkey.

The toolbox serves the script itself, at `/klarna-purchase-exporter.user.js`. When an update of the toolbox contains a new version of the script, Tampermonkey fetches it from there. For this, `APP_URL` or `CORS_ORIGINS` has to contain the address you open the toolbox with.

#### Export your purchases

1. Log in at <https://app.klarna.com/manage-payments>. If the page was already open, reload it.
2. At the bottom left, choose a year or **All years**. The year is that of the payment, so instalments across two years appear in both.
3. Click **Export purchases (JSON)** and wait for the download. It takes about half a second per purchase.

#### Match the payments

1. **Upload** the export, emails or both on the Klarna Extender page. Further uploads are added to the purchases already loaded.
2. **Choose the date range** of the transactions to look at.
3. **Match and review.** Every match shows its confidence and the new description and notes. Select the ones you want and click **Apply Selected**. Only then is something written to Firefly III: the description is replaced, the notes are added to existing ones, and the transaction is tagged so that it can be skipped next time.
4. **Match the rest manually**, if needed, by linking one or more purchases to a transaction. Go back to the previous step to apply these matches.

Bank transfers are matched by payment reference, direct debits and card payments by amount, date and shop, and refunds by the earlier payment. A warning shows other payments with the same reference, which can reveal purchases that were paid twice.

Some shops do not tell Klarna what was bought. These purchases only add the shop and the order details.

#### Savings accounts

The user script can also export the savings accounts at Klarna, together with the Klarna current account that withdrawals go through. These are new transactions, so the file is a CSV for the [CSV Importer](#csv-importer), not for the Klarna Extender.

1. Open **Karten & Konten** on the Klarna website and confirm your identity there.
2. At the bottom left, choose a year or **All years**. With the date next to it, earlier transactions are left out, for example those you have imported already.
3. If you import the statements of another bank account as well, enter its IBAN. Transfers with it are left out, because they would appear twice.
4. Click **Send savings to toolbox**. It opens the CSV Importer with the transactions, see [Bank websites](#bank-websites).

Transfers between the Klarna accounts are listed once. Create the accounts in Firefly III with their IBANs first, because they are recognized by them. The columns from `signed_amount` on are meant for the Firefly III Data Importer: there, the amount is negative for outgoing payments.

> [!NOTE]
> The user script only reads, and sends nothing anywhere except to Klarna and, when you ask for it, to the toolbox. The exported files contain personal data, so keep them private. The script uses undocumented requests of the Klarna website, so a change there can break it. Not affiliated with Klarna.

### CSV Importer

Generic CSV import tool with visual column mapping, data transformation rules, and preview. Configurations can be saved for reuse.

With **Skip duplicates** switched on, transactions whose external ID and amount are in Firefly III already are left out, no matter how they were imported.

#### Card statements

Statements of the **Miles & More credit card** (Deutsche Bank, Germany) need no mapping. Upload the CSV from the website of the card: the importer recognizes it, checks that the transactions add up to the total, and assigns all columns.

- The card has to be an asset account with the role **Credit card**. With several cards, enter the card number as account number, so that the right one is found. The last four digits are enough.
- The monthly payment is not part of the statement. It comes with the transactions of the bank account, where a rule can turn it into a transfer to the card.
- Import the statement before you use the extenders for Amazon, PayPal and Klarna, as they add details to existing transactions.

#### Bank websites

For some banks, a user script for Tampermonkey exports transactions from the website, where you are logged in yourself:

- **ING Germany**: mortgages
- **Klarna**: savings accounts, see [above](#savings-accounts)

Both can be installed from the CSV Importer page. For Tampermonkey itself, see [Set up the export](#set-up-the-export-once-per-browser).

**Send to toolbox** opens the importer in a new tab with the transactions loaded and all columns assigned. Check them there and start the import yourself. The file is passed on within the browser, so no password or token is needed. This works at the address the script was installed from, which has to be listed in `CORS_ORIGINS`.

**Save (CSV)** downloads the file instead. To import it, load the configuration [`user-script-csv-config.json`](public/user-script-csv-config.json) in the importer; the toolbox serves it at `/user-script-csv-config.json`.

Create the accounts in Firefly III with their IBANs first, because they are recognized by them.

#### ING mortgages

1. Log in at <https://banking.ing.de> and open **Meine Konten**.
2. At the bottom left, choose the first day to export. Without one, you get everything ING shows, which is about a year.
3. Keep **Without direct debits** ticked if you import the bank account that pays the instalments. Otherwise they would appear twice. For the balance of the loan to be right, these payments need the loan as their destination account in Firefly III, for example by means of a rule.
4. Click **Send loans to toolbox**.

The export contains interest, special repayments and other payments of all mortgages.

> [!NOTE]
> The user script only reads the pages of the website, so a change there can break it. Not affiliated with ING.

### FinTS Importer

Direct import for German banks via FinTS/HBCI. Supports TAN procedures (mobile/push). Requires [FinTS product registration](https://www.fints.org/de/hersteller/produktregistrierung).

The server keeps the import configuration (column mapping, account, date range) and the connection settings (bank URL, device ID) in `data/`, so they are available from any client. The banking PIN is stored only if you opt in with the checkbox. **It is then stored in plain text**, so it is only as safe as the host. In Docker, the [compose.yaml](compose.yaml) keeps `data/` in a volume.

> [!IMPORTANT]
> When FinTS is configured, the server downloads the current German bank index from aqbanking during startup and uses it to populate the bank selector: `https://github.com/aqbanking/aqbanking/raw/refs/heads/master/src/libs/plugins/bankinfo/generic/de.tar.bz2`

---

## Installation

### Docker (Recommended)

Use the provided [compose.yaml](compose.yaml):

```bash
docker compose up -d
```

Binds to `127.0.0.1:3000`. Use a reverse proxy for TLS/Auth.

### Manual Installation

Requires Node.js 20+.

```bash
# Clone the repository
git clone https://github.com/taker218/toolbox-for-firefly-iii.git
cd toolbox-for-firefly-iii

# Install dependencies
npm install

# Copy and edit the environment file
cp .env.example .env

# Build and start
npm run build
npm start
```

For development with hot reload:

```bash
npm run dev
```

> **Note:** Manual execution binds to `0.0.0.0` (all interfaces). Ensure port 3000 is firewalled or proxied. Docker binds to localhost by default.

---

## Configuration

Configuration is handled through environment variables. Copy `.env.example` to `.env` and adjust the values for your setup.

### Core Settings

| Variable | Description | Default |
|----------|-------------|---------|
| `FIREFLY_API_URL` | URL of your Firefly III instance | Required |
| `FIREFLY_API_TOKEN` | Firefly III Personal Access Token | Required |
| `FIREFLY_TIMEOUT_SECONDS` | How long to wait for a single answer from Firefly III | `30` |
| `PORT` | Server port | `3000` |
| `APP_URL` | Public URL (for OAuth callbacks) | `http://localhost:3000` |
| `NODE_ENV` | `development` or `production` | `development` |
| `CORS_ORIGINS` | Allowed CORS origins (comma-separated) | Localhost URLs |

Create a Personal Access Token in Firefly III under Profile, OAuth, Personal Access Tokens. See the [Firefly III documentation](https://docs.firefly-iii.org/how-to/firefly-iii/features/api/#personal-access-tokens) for details.

### Authentication

The toolbox supports multiple authentication methods. In production, authentication is required unless explicitly disabled.

| Variable | Description |
|----------|-------------|
| `AUTH_METHODS` | Comma-separated list: `basic`, `oidc`, `firefly`, `none` (e.g., `basic,firefly`) |
| `AUTH_SESSION_SECRET` | Session secret (required in production) |
| `AUTH_ALLOW_INSECURE` | Set to `true` to allow running without authentication in production (not recommended) |

If `AUTH_METHODS` is not set, all configured methods are auto-detected. Set it explicitly to restrict which methods are shown on the login page.

**Basic Authentication**

| Variable | Description |
|----------|-------------|
| `AUTH_BASIC_USERNAME` | Username |
| `AUTH_BASIC_PASSWORD` | Password |

**OIDC (Authentik, Keycloak, etc.)**

| Variable | Description |
|----------|-------------|
| `AUTH_OIDC_ISSUER_URL` | Issuer URL |
| `AUTH_OIDC_CLIENT_ID` | Client ID |
| `AUTH_OIDC_CLIENT_SECRET` | Client secret |
| `AUTH_OIDC_SCOPES` | Scopes (default: `openid profile email`) |

**Firefly III OAuth**

| Variable | Description |
|----------|-------------|
| `AUTH_FIREFLY_CLIENT_ID` | OAuth client ID |
| `AUTH_FIREFLY_CLIENT_SECRET` | OAuth client secret |

### AI Providers

AI features (category and tag suggestions) require either OpenAI or a local Ollama instance.

| Variable | Description | Default |
|----------|-------------|---------|
| `AI_PROVIDER` | `openai` or `ollama` | Auto-detect |
| `AI_MODEL` | Override model for any provider | - |
| `AI_TIMEOUT_SECONDS` | How long to wait for an answer from the AI provider | `300` |

**OpenAI**

| Variable | Description | Default |
|----------|-------------|---------|
| `OPENAI_API_KEY` | API key | - |
| `OPENAI_API_URL` | API URL (for compatible services) | `https://api.openai.com/v1` |
| `OPENAI_MODEL` | Model name | `gpt-4o-mini` |

**Ollama**

| Variable | Description | Default |
|----------|-------------|---------|
| `OLLAMA_API_URL` | Ollama API URL | `http://localhost:11434` |
| `OLLAMA_MODEL` | Model name | `llama3.2` |

### Additional Options

| Variable | Description | Default |
|----------|-------------|---------|
| `DEFAULT_LOCALE` | Default language: `en` or `de` | Auto-detect from browser |
| `FINTS_PRODUCT_ID` | FinTS registration ID for German bank imports | - |
| `FINTS_SYSTEM_ID_STORE_PATH` | File for FinTS connection settings and device ID | `data/fints-system-ids.json` |
| `FINTS_IMPORT_CONFIG_STORE_PATH` | File for FinTS import configurations | `data/fints-import-configs.json` |
| `FINTS_LOG_REDACTION` | Redact sensitive FinTS payloads from logs. Set to `false` to disable explicitly. | `true` |
| `LOG_LEVEL` | `error`, `warn`, `info`, or `debug` | `info` |
| `NUMBER_FORMAT_LOCALE` | Locale for parsing numbers | `en-US` |
| `NUMBER_FORMAT_DECIMAL` | Decimal separator | `.` |
| `NUMBER_FORMAT_THOUSANDS` | Thousands separator | `,` |

---

## Deployment

### Reverse Proxy Setup

When running behind a reverse proxy (nginx, Caddy, Traefik), configure the following:

1. **Enable TLS** on the proxy. Financial data should never travel over plain HTTP.

2. **Set `APP_URL`** to the external URL (e.g., `https://toolbox.example.com`).

3. **Set `CORS_ORIGINS`** to match the external URL exactly.

4. **Forward headers** for proper protocol detection:

   ```nginx
   # nginx
   location / {
       proxy_pass http://127.0.0.1:3000;
       proxy_http_version 1.1;
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
       
       # Required for SSE streaming
       proxy_buffering off;
       proxy_cache off;
       proxy_read_timeout 86400s;
   }
   ```

5. **Disable buffering** for Server-Sent Events. The toolbox uses SSE for real-time progress updates during long-running operations. Ensure your proxy does not buffer responses for `/api/*` routes.

### Security Recommendations

The toolbox proxies all requests to Firefly III using your API token. A compromised instance means full access to your financial data.

**Single-Tenant Architecture**

This application is designed for single-tenant use. All users share the same Firefly III API token, meaning everyone who can log in has identical access to all transactions, categories, and tags. This is intentional for households sharing a single budget. If you need per-user access control, deploy separate instances with separate API tokens.

**Production Checklist**

| Requirement | How |
|-------------|-----|
| Authentication | Set `AUTH_METHODS` to `basic`, `oidc`, `firefly`, or a combination |
| Session secret | Set `AUTH_SESSION_SECRET` to a random 32+ character string |
| CORS origins | Set `CORS_ORIGINS` to your exact frontend URL |
| Network binding | Use the default localhost binding in Docker |
| TLS | Terminate at your reverse proxy |
| Secrets | Store `.env` with restricted permissions (`chmod 600`) |

---

## Troubleshooting

**504 Gateway Timeout**

Long-running operations may exceed your proxy's default timeout. Increase the read timeout to at least the timeout in the settings of the toolbox (600 seconds by default):

```nginx
proxy_read_timeout 600s;
```

For very large datasets (10,000+ transactions), process in smaller date ranges.

**CORS Errors**

Ensure `CORS_ORIGINS` matches your URL exactly without trailing slashes. Set `APP_URL` when running behind a proxy.

**CSRF Token Errors**

Add `X-Forwarded-Proto` header in your proxy configuration and ensure `APP_URL` matches the actual access URL.

**401 Unauthorized from Firefly III**

Verify your API token is valid and not expired. Generate a new Personal Access Token in Firefly III if needed.

**Connection Refused**

If both services run in Docker, use container names instead of `localhost`:

```yaml
FIREFLY_API_URL=http://firefly:8080
```

For self-signed certificates, set `NODE_EXTRA_CA_CERTS` to your CA certificate path.

---

## Contributing

Contributions are welcome. Please submit PRs to the `main` branch.

**Development Commands**

```bash
npm run dev          # Start development server
npm run build        # Production build
npm run typecheck    # TypeScript validation
npm run lint         # ESLint
npm test             # Unit tests
npm run i18n:check   # Translation keys
npm run format       # Prettier
```

## License

This project is released under the [Unlicense](LICENSE), dedicating it to the public domain. You are free to use, modify, and distribute it for any purpose without restrictions.
