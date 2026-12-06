import type { LineBlameLine } from './types.js';

export const localVersioningStatusCache = new Map<string, Promise<'versioned' | 'unversioned' | 'unknown'>>();

export const localSvnUrlCache = new Map<string, Promise<string>>();

export const svnBlameCache = new Map<string, Promise<LineBlameLine[]>>();

export const gitLineBlameCache = new Map<string, Promise<LineBlameLine[]>>();

export function clearSvnProbeCaches(): void {
  localVersioningStatusCache.clear();
  localSvnUrlCache.clear();
  svnBlameCache.clear();
  gitLineBlameCache.clear();
}
