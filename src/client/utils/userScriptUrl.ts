import type { ExtensionInfo } from '@shared/types/extensions';

/** User script managers offer to install a script when this address is opened */
export const userScriptUrl = ({ file }: Pick<ExtensionInfo, 'file'>): string =>
  `/api/user-scripts/${encodeURIComponent(file)}`;
