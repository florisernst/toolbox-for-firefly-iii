import { createHash } from 'crypto';
import { z } from 'zod';
import type { ConverterConfig } from '../../shared/types/converter.js';
import type {
  AccountColumn,
  IdColumn,
  ImportProfile,
  ImportSource,
  PayeeColumn,
} from '../../shared/types/extensions.js';
import type { FireflyAccount } from '../../shared/types/firefly.js';

/**
 * Import profiles describe the file of a bank: which lines are transactions, whether they are
 * complete, and values that need Firefly III or the whole file. The blocks of the CSV Importer do
 * the rest.
 */

const pattern = z.string().refine((value) => {
  try {
    return Boolean(new RegExp(value));
  } catch {
    return false;
  }
}, 'Invalid regular expression');

const column = z.string().min(1);

const sourceSchema = z.strictObject({
  detect: z.array(z.string().min(1)).min(1),
  delimiter: z.string().length(1).default(','),
  quoteChar: z.string().length(1).default('"'),
  decimalSeparator: z.enum(['.', ',']).default('.'),
  header: z.string().min(1),
  rows: z.strictObject({ column, matches: pattern }).optional(),
  total: z.strictObject({ label: z.string().min(1), column }).optional(),
  columns: z
    .array(
      z.discriminatedUnion('type', [
        z.strictObject({
          type: z.literal('account'),
          name: column,
          role: z.string().min(1),
          number: pattern.optional(),
        }),
        z.strictObject({
          type: z.literal('payee'),
          name: column,
          from: column,
          pattern: pattern.optional(),
          aliases: z.array(z.strictObject({ matches: pattern, name: column })).optional(),
          amount: column,
        }),
        z.strictObject({
          type: z.literal('id'),
          name: column,
          prefix: z.string().min(1),
          columns: z.array(column).min(1),
        }),
      ])
    )
    .default([]),
});

const profileSchema = z.looseObject({
  name: z.string().min(1),
  description: z.string().optional(),
  source: sourceSchema,
  swimlanes: z
    .array(
      z.looseObject({
        id: z.string(),
        targetColumn: z.string(),
        blocks: z.array(z.looseObject({ id: z.string(), type: z.string() })),
        enabled: z.boolean(),
      })
    )
    .min(1),
});

/** Read an import profile, with an error that tells what is wrong */
export function parseImportProfile(content: string): ImportProfile {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    throw new Error('This is not a valid JSON file');
  }
  const result = profileSchema.safeParse(json);
  if (!result.success) {
    const [issue] = result.error.issues;
    throw new Error(`${issue.path.join('.') || 'profile'}: ${issue.message}`);
  }
  return result.data as unknown as ImportProfile;
}

export function matchesProfile(content: string, { detect }: Pick<ImportSource, 'detect'>): boolean {
  return detect.every((text) => content.includes(text));
}

function splitLine(line: string, delimiter: string, quote: string): string[] {
  const fields: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === quote) {
      if (quoted && line[i + 1] === quote) field += line[++i];
      else quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      fields.push(field.trim());
      field = '';
    } else {
      field += char;
    }
  }
  return [...fields, field.trim()];
}

function toCents(value: string, decimalSeparator: '.' | ','): number {
  const plain = value.replace(decimalSeparator === ',' ? /\./g : /,/g, '').replace(',', '.');
  const cents = Math.round(Number(plain) * 100);
  if (!value || Number.isNaN(cents)) throw new Error(`Invalid amount in the file: "${value}"`);
  return cents;
}

/** Columns with the same name get a number, otherwise only the first one could be used */
function numberHeaders(headers: string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((header) => {
    const count = (seen.get(header) ?? 0) + 1;
    seen.set(header, count);
    return count === 1 ? header : `${header} (${count})`;
  });
}

/** The only account with this role, or the one with the same number */
export function findOwnAccount(
  accounts: FireflyAccount[],
  { role, number }: Pick<AccountColumn, 'role' | 'number'>,
  content: string
): string {
  const lastDigits = (number && new RegExp(number, 'm').exec(content)?.[1]) || '';
  const candidates = accounts.filter((a) => a.attributes.account_role === role);
  const active = candidates.filter((a) => a.attributes.active);
  const sameNumber = lastDigits
    ? candidates.filter((a) => a.attributes.account_number?.replace(/\s/g, '').endsWith(lastDigits))
    : [];
  if (sameNumber.length === 1) return sameNumber[0].attributes.name;
  // A different number means that it is another account
  if (active.length === 1 && !active[0].attributes.account_number) return active[0].attributes.name;
  throw new Error(
    `No account${lastDigits && ` with a number ending in ${lastDigits}`} found. In Firefly III, ` +
      `create an asset account with the role "${role}" and enter its account number.`
  );
}

const MIN_COMMON_LENGTH = 8;

/** Who was paid, by the name of an account that exists already if there is one */
export function findPayee(
  text: string,
  { pattern, aliases = [] }: Pick<PayeeColumn, 'pattern' | 'aliases'>,
  accountNames: string[]
): string {
  const name = ((pattern && new RegExp(pattern, 'i').exec(text)?.[1]) || text).trim();
  const alias = aliases.find(({ matches }) => new RegExp(matches, 'i').test(name))?.name;
  const payee = (alias ?? name).toLowerCase();

  const same = accountNames.find((a) => a.toLowerCase() === payee);
  if (same || alias) return same ?? alias!;

  // Banks cut names off and add the number of the shop
  const short = payee.replace(/\s+\d+$/, '');
  const withoutNumber = accountNames.find((a) => a.toLowerCase() === short);
  if (withoutNumber) return withoutNumber;
  const similar = accountNames.filter((account) => {
    const other = account.toLowerCase();
    return (
      Math.min(other.length, short.length) >= MIN_COMMON_LENGTH &&
      (other.startsWith(short) || short.startsWith(other))
    );
  });
  return similar.length === 1 ? similar[0] : name;
}

export interface ProfileAccounts {
  asset: FireflyAccount[];
  expense: FireflyAccount[];
  revenue: FireflyAccount[];
}

export const needsAccounts = ({ source }: ImportProfile): boolean =>
  source.columns.some(({ type }) => type !== 'id');

/** Turn the file of a bank into a plain CSV with the additional columns of the profile */
export function prepareFile(
  content: string,
  { source }: ImportProfile,
  accounts: ProfileAccounts
): string {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim());
  const headerIndex = lines.findIndex((line) => line.startsWith(source.header));
  if (headerIndex < 0) throw new Error(`The file has no line starting with "${source.header}"`);

  const split = (line: string) => splitLine(line, source.delimiter, source.quoteChar);
  const headers = numberHeaders(split(lines[headerIndex]));
  const below = lines.slice(headerIndex + 1).map(split);
  const indexOf = (name: string): number => {
    const index = headers.indexOf(name);
    if (index < 0) throw new Error(`The file has no column "${name}"`);
    return index;
  };
  const cents = (row: string[], name: string) =>
    toCents(row[indexOf(name)] ?? '', source.decimalSeparator);

  const { rows: filter, total } = source;
  const rows = below.filter(
    (row) =>
      row[0] !== total?.label &&
      (!filter || new RegExp(filter.matches).test(row[indexOf(filter.column)] ?? ''))
  );

  if (total) {
    const totalRow = below.find((row) => row[0] === total.label);
    if (!totalRow) throw new Error(`The file has no total ("${total.label}"). Is it complete?`);
    const difference =
      rows.reduce((sum, row) => sum + cents(row, total.column), 0) - cents(totalRow, total.column);
    if (difference !== 0) {
      throw new Error(
        `The transactions differ from the total in the file by ${(difference / 100).toFixed(2)}`
      );
    }
  }

  const names = {
    expense: accounts.expense.map((a) => a.attributes.name),
    revenue: accounts.revenue.map((a) => a.attributes.name),
  };

  const readId = ({ prefix, columns }: IdColumn): string[] => {
    const seen = new Map<string, number>();
    return rows.map((row) => {
      // Two equal rows are two transactions, so they are numbered. The ID has to stay as it is:
      // transactions imported earlier are recognized by it.
      const key = columns.map((name) => row[indexOf(name)] ?? '').join('|');
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      return prefix + createHash('sha256').update(`${key}|${count}`).digest('hex').slice(0, 24);
    });
  };

  const computed = source.columns.map((definition): string[] => {
    switch (definition.type) {
      case 'account': {
        const account = findOwnAccount(accounts.asset, definition, content);
        return rows.map(() => account);
      }
      case 'payee':
        return rows.map((row) =>
          findPayee(
            row[indexOf(definition.from)] ?? '',
            definition,
            cents(row, definition.amount) > 0 ? names.revenue : names.expense
          )
        );
      case 'id':
        return readId(definition);
    }
  });

  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  return [
    [...headers, ...source.columns.map(({ name }) => name)],
    ...rows.map((row, i) => [
      ...headers.map((_, index) => row[index] ?? ''),
      ...computed.map((values) => values[i]),
    ]),
  ]
    .map((row) => row.map(quote).join(','))
    .join('\n');
}

/** Configuration for the prepared file, which is always a plain CSV */
export function getConverterConfig(profile: ImportProfile): Partial<ConverterConfig> {
  return {
    ...profile,
    csvOptions: { delimiter: ',', quoteChar: '"', hasHeader: true, skipRows: 0, encoding: 'UTF-8' },
  };
}
