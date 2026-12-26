import type { ConverterConfig } from './converter.js';

/** Files that add support for a bank or shop without changing the toolbox */
export type ExtensionType = 'importProfile' | 'userScript';

/** Files that a user script makes: for the CSV Importer, or with purchases of a payment service */
export const USER_SCRIPT_OUTPUTS = ['csv', 'purchases'] as const;
export type UserScriptOutput = (typeof USER_SCRIPT_OUTPUTS)[number];

export interface ExtensionInfo {
  /** File name in the extensions directory */
  file: string;
  type: ExtensionType;
  name: string;
  description?: string;
  /** Websites that a user script runs on */
  matches?: string[];
  /** What a user script makes, if it says so. It is offered on the pages that read this. */
  outputs?: UserScriptOutput[];
  /** Why the file cannot be used */
  error?: string;
}

export interface ExtensionList {
  extensions: ExtensionInfo[];
  /** Files can only be changed here if a login is required */
  canUpload: boolean;
}

/** Column with the name of the own account that the file belongs to */
export interface AccountColumn {
  type: 'account';
  name: string;
  /** Role in Firefly III, such as "ccAsset" for credit cards */
  role: string;
  /** Regular expression, its group is the end of the account number as written in the file */
  number?: string;
}

/** Column with the name of the shop or person, by an existing account if there is one */
export interface PayeeColumn {
  type: 'payee';
  name: string;
  from: string;
  /** Regular expression, its group is the name within the text */
  pattern?: string;
  /** Names for texts that say little about who was paid */
  aliases?: Array<{ matches: string; name: string }>;
  /** Column whose sign tells payments from refunds */
  amount: string;
}

/** Column with an ID that is the same each time the file is imported */
export interface IdColumn {
  type: 'id';
  name: string;
  prefix: string;
  columns: string[];
}

export type ComputedColumn = AccountColumn | PayeeColumn | IdColumn;

/** How to turn the file of a bank into a plain table */
export interface ImportSource {
  /** Texts that all have to occur in the file */
  detect: string[];
  delimiter: string;
  quoteChar: string;
  decimalSeparator: '.' | ',';
  /** Start of the line with the column names. Lines above are left out. */
  header: string;
  /** Rows to keep */
  rows?: { column: string; matches: string };
  /** Row whose first field has this label, and the column that has to add up to it */
  total?: { label: string; column: string };
  columns: ComputedColumn[];
}

/** Configuration of the CSV Importer that also knows how to read the file of a bank */
export type ImportProfile = Pick<ConverterConfig, 'name' | 'swimlanes'> &
  Partial<Omit<ConverterConfig, 'name' | 'swimlanes'>> & { source: ImportSource };

/** What the importer needs to recognize a file */
export interface ImportProfileInfo {
  file: string;
  name: string;
  detect: string[];
}
