/**
 * Extensions are files in a directory of the server. They add support for a bank or shop without
 * changing the toolbox.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import path from 'path';
import type { ExtensionInfo, ExtensionType, ImportProfile } from '../../shared/types/extensions.js';
import { config } from '../config/index.js';
import { parseUserScript } from '../utils/userScript.js';
import { parseImportProfile } from './importProfiles.js';

interface ExtensionKind {
  type: ExtensionType;
  suffix: string;
  /** Throws if the content cannot be used */
  describe: (
    content: string
  ) => Pick<ExtensionInfo, 'name' | 'description' | 'matches' | 'outputs'>;
}

const KINDS: ExtensionKind[] = [
  {
    type: 'importProfile',
    suffix: '.profile.json',
    describe: (content) => {
      const { name, description } = parseImportProfile(content);
      return { name, description };
    },
  },
  { type: 'userScript', suffix: '.user.js', describe: parseUserScript },
];

// No separators and no leading dot, so that a file is always in the directory itself
const FILE_NAME = /^[A-Za-z0-9][\w.-]*$/;

const getDirectory = (): string => path.resolve(config.extensionsDir);

const findKind = (file: string): ExtensionKind | undefined =>
  FILE_NAME.test(file) ? KINDS.find(({ suffix }) => file.endsWith(suffix)) : undefined;

function describeExtension(kind: ExtensionKind, file: string, content: string): ExtensionInfo {
  try {
    return { file, type: kind.type, ...kind.describe(content) };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return { file, type: kind.type, name: file, error: message };
  }
}

function readFiles(type?: ExtensionType): Array<{ info: ExtensionInfo; content: string }> {
  const directory = getDirectory();
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .sort()
    .flatMap((file) => {
      const kind = findKind(file);
      if (!kind || (type && kind.type !== type)) return [];
      const content = readFileSync(path.join(directory, file), 'utf-8');
      return [{ info: describeExtension(kind, file, content), content }];
    });
}

export const listExtensions = (): ExtensionInfo[] => readFiles().map(({ info }) => info);

/** Usable import profiles with their file names */
export const getImportProfiles = (): Array<{ file: string; profile: ImportProfile }> =>
  readFiles('importProfile')
    .filter(({ info }) => !info.error)
    .map(({ info, content }) => ({ file: info.file, profile: parseImportProfile(content) }));

/** Content of a user script, or undefined if there is no usable one with this name */
export const getUserScript = (file: string): string | undefined =>
  readFiles('userScript').find(({ info }) => info.file === file && !info.error)?.content;

/** Add an extension or replace the one with the same file name */
export function saveExtension(file: string, content: string): ExtensionInfo {
  const kind = findKind(file);
  if (!kind) {
    throw new Error(
      `File names of extensions end with ${KINDS.map(({ suffix }) => suffix).join(' or ')}`
    );
  }
  const info = describeExtension(kind, file, content);
  if (info.error) throw new Error(info.error);
  mkdirSync(getDirectory(), { recursive: true });
  writeFileSync(path.join(getDirectory(), file), content, 'utf-8');
  return info;
}

/** Returns false if there is no such extension */
export function deleteExtension(file: string): boolean {
  const target = path.join(getDirectory(), file);
  if (!findKind(file) || !existsSync(target)) return false;
  rmSync(target);
  return true;
}
