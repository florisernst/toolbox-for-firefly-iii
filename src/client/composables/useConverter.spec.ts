import { describe, expect, it } from 'vitest';
import { useConverter } from './useConverter';

const csv = (content: string) => new File([content], 'export.csv', { type: 'text/csv' });
const HEADER =
  'type,date,amount,description,source_name,destination_name,external_id,signed_amount';
const ROW = 'deposit,2030-01-02,5.00,Interest,Bank,Savings,a:1,-5.00';

describe('files with the column names of Firefly III', () => {
  it('need no mapping', async () => {
    const converter = useConverter();
    await converter.parseCSV(csv(`${HEADER}\n${ROW}`));
    expect(converter.exportCSV().trim().split('\n')).toEqual([
      'type,date,amount,description,source_name,destination_name,external_id',
      'deposit,2030-01-02,5.00,Interest,Bank,Savings,a:1',
    ]);
    expect(converter.validateForImport().valid).toBe(true);
  });

  it('keep an existing mapping', async () => {
    const converter = useConverter();
    const { id } = converter.config.value.swimlanes[0];
    converter.updateSwimlaneBlocks(id, [{ id: 'a', type: 'static', value: 'withdrawal' }]);
    await converter.parseCSV(csv(`${HEADER}\n${ROW}`));
    expect(converter.config.value.swimlanes[0].blocks).toEqual([
      { id: 'a', type: 'static', value: 'withdrawal' },
    ]);
  });

  it('are not mistaken for other files', async () => {
    const converter = useConverter();
    await converter.parseCSV(csv('date,text\n2030-01-02,x'));
    expect(converter.config.value.swimlanes.flatMap(({ blocks }) => blocks)).not.toContainEqual(
      expect.objectContaining({ sourceColumn: 'date' })
    );
  });
});
