import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../config/index.js';
import {
  deleteExtension,
  getImportProfiles,
  getUserScript,
  listExtensions,
  saveExtension,
} from './extensions.js';

const PROFILE = JSON.stringify({
  name: 'Example',
  source: { detect: ['x'], header: 'Date' },
  swimlanes: [{ id: 'date', targetColumn: 'date', blocks: [], enabled: true }],
});

let root: string;
const previous = config.extensionsDir;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'extensions-'));
  config.extensionsDir = path.join(root, 'extensions');
});
afterEach(() => {
  config.extensionsDir = previous;
  rmSync(root, { recursive: true });
});

describe('extensions', () => {
  it('works without a directory and creates it when needed', () => {
    expect(listExtensions()).toEqual([]);
    saveExtension('example.profile.json', PROFILE);
    expect(listExtensions()).toEqual([
      { file: 'example.profile.json', type: 'importProfile', name: 'Example' },
    ]);
    expect(deleteExtension('example.profile.json')).toBe(true);
    expect(deleteExtension('example.profile.json')).toBe(false);
  });

  it('shows files that cannot be used, but does not use them', () => {
    saveExtension('example.profile.json', PROFILE);
    writeFileSync(path.join(config.extensionsDir, 'broken.profile.json'), '{');
    writeFileSync(path.join(config.extensionsDir, 'notes.txt'), 'x');
    expect(listExtensions().map(({ file, error }) => [file, Boolean(error)])).toEqual([
      ['broken.profile.json', true],
      ['example.profile.json', false],
    ]);
    expect(getImportProfiles().map(({ file }) => file)).toEqual(['example.profile.json']);
  });

  it('delivers only usable user scripts', () => {
    const script = `// ==UserScript==
// @name Example
// @version 1
// @match https://bank.example.com/*
// ==/UserScript==`;
    expect(saveExtension('example.user.js', script)).toEqual({
      file: 'example.user.js',
      type: 'userScript',
      name: 'Example',
      matches: ['https://bank.example.com/*'],
    });
    saveExtension('example.profile.json', PROFILE);
    writeFileSync(path.join(config.extensionsDir, 'broken.user.js'), 'x');
    expect(getUserScript('example.user.js')).toBe(script);
    expect(getUserScript('broken.user.js')).toBeUndefined();
    expect(getUserScript('example.profile.json')).toBeUndefined();
    expect(getUserScript('../extensions/example.user.js')).toBeUndefined();
  });

  it('refuses other files and paths outside of the directory', () => {
    writeFileSync(path.join(root, 'secret.profile.json'), PROFILE);
    expect(() => saveExtension('../evil.profile.json', PROFILE)).toThrow('.profile.json');
    expect(() => saveExtension('config.json', PROFILE)).toThrow('.profile.json');
    expect(() => saveExtension('broken.profile.json', '{')).toThrow('JSON');
    expect(deleteExtension('../secret.profile.json')).toBe(false);
    expect(existsSync(path.join(root, 'secret.profile.json'))).toBe(true);
    expect(existsSync(path.join(root, 'evil.profile.json'))).toBe(false);
  });
});
