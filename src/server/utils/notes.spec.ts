import { describe, expect, it } from 'vitest';
import { appendNotes } from './notes.js';

describe('appendNotes', () => {
  it('uses the new notes when there are none yet', () => {
    expect(appendNotes(null, 'new')).toBe('new');
    expect(appendNotes('  ', 'new')).toBe('new');
  });

  it('keeps existing notes', () => {
    expect(appendNotes('statement text', 'new')).toBe('statement text\n\nnew');
  });

  it('does not add the same notes twice', () => {
    expect(appendNotes('statement text\n\nnew', 'new')).toBe('statement text\n\nnew');
  });
});
