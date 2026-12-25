import { describe, expect, it, vi } from 'vitest';
import { createApp } from 'vue';
import { useUserScriptImport } from './useUserScriptImport';

describe('useUserScriptImport', () => {
  it('announces itself and accepts files from the same page only', async () => {
    const postMessage = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const onImport = vi.fn().mockResolvedValue(undefined);
    const app = createApp({
      setup: () => useUserScriptImport('csv', onImport),
      render: () => null,
    });
    app.mount(document.createElement('div'));
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'csv-importer-ready' },
      window.location.origin
    );

    const send = (origin: string, data: unknown) =>
      window.dispatchEvent(new MessageEvent('message', { origin, data }));
    const data = { type: 'csv-import', name: 'loans.csv', csv: 'a,b' };
    send('https://evil.example', data);
    send(window.location.origin, { ...data, csv: undefined });
    send(window.location.origin, data);
    await vi.waitFor(() => expect(onImport).toHaveBeenCalled());

    expect(onImport).toHaveBeenCalledTimes(1);
    const [file] = onImport.mock.calls[0];
    expect([file.name, await file.text()]).toEqual(['loans.csv', 'a,b']);

    app.unmount();
    send(window.location.origin, data);
    expect(onImport).toHaveBeenCalledTimes(1);
  });
});
