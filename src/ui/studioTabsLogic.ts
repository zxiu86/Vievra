export interface StudioContextTabState {
  openTabs: string[];
  activeTab: string | null;
  drafts: Record<string, string>;
}

export function createEmptyTabState(): StudioContextTabState {
  return {
    openTabs: [],
    activeTab: null,
    drafts: {},
  };
}

export function openStudioTab(
  state: StudioContextTabState,
  path: string,
): StudioContextTabState {
  const exists = state.openTabs.includes(path);
  if (exists && state.activeTab === path) return state;
  return {
    ...state,
    openTabs: exists ? state.openTabs : [...state.openTabs, path],
    activeTab: path,
  };
}

export function closeStudioTab(
  state: StudioContextTabState,
  path: string,
  options: { discardDraft?: boolean } = {},
): StudioContextTabState {
  const idx = state.openTabs.indexOf(path);
  if (idx === -1 && state.activeTab !== path) return state;

  const nextTabs = state.openTabs.filter((p) => p !== path);
  let nextActive = state.activeTab;
  if (state.activeTab === path) {
    if (nextTabs.length === 0) {
      nextActive = null;
    } else if (idx >= 0) {
      nextActive = nextTabs[Math.min(idx, nextTabs.length - 1)] ?? null;
    } else {
      nextActive = nextTabs[0] ?? null;
    }
  }

  let nextDrafts = state.drafts;
  if (options.discardDraft !== false && path in state.drafts) {
    nextDrafts = { ...state.drafts };
    delete nextDrafts[path];
  }

  return {
    openTabs: nextTabs,
    activeTab: nextActive,
    drafts: nextDrafts,
  };
}

export function updateTabDraft(
  state: StudioContextTabState,
  path: string,
  draftValue: string,
  savedValue: string,
): StudioContextTabState {
  const isDirty = draftValue !== savedValue;
  if (!isDirty) {
    if (!(path in state.drafts)) return state;
    const nextDrafts = { ...state.drafts };
    delete nextDrafts[path];
    return { ...state, drafts: nextDrafts };
  }
  if (state.drafts[path] === draftValue) return state;
  return {
    ...state,
    drafts: {
      ...state.drafts,
      [path]: draftValue,
    },
  };
}

export function clearTabDrafts(
  state: StudioContextTabState,
  paths?: string[],
): StudioContextTabState {
  if (!paths) {
    if (Object.keys(state.drafts).length === 0) return state;
    return { ...state, drafts: {} };
  }
  const nextDrafts = { ...state.drafts };
  let changed = false;
  for (const p of paths) {
    if (p in nextDrafts) {
      delete nextDrafts[p];
      changed = true;
    }
  }
  return changed ? { ...state, drafts: nextDrafts } : state;
}

export function getDirtyTabPaths(state: StudioContextTabState): string[] {
  return Object.keys(state.drafts);
}

export function isTabDirty(state: StudioContextTabState, path: string): boolean {
  return Object.prototype.hasOwnProperty.call(state.drafts, path);
}

export function migrateTabPaths(
  state: StudioContextTabState,
  oldPath: string,
  newPath: string,
  isFolder: boolean,
): StudioContextTabState {
  const prefix = `${oldPath}/`;
  const remap = (p: string): string => {
    if (p === oldPath) return newPath;
    if (isFolder && p.startsWith(prefix)) {
      return `${newPath}/${p.slice(prefix.length)}`;
    }
    return p;
  };

  const nextTabs = Array.from(new Set(state.openTabs.map(remap)));
  const nextActive = state.activeTab ? remap(state.activeTab) : null;
  const nextDrafts: Record<string, string> = {};
  for (const [k, v] of Object.entries(state.drafts)) {
    nextDrafts[remap(k)] = v;
  }

  return {
    openTabs: nextTabs,
    activeTab: nextActive,
    drafts: nextDrafts,
  };
}

export function removeTabPaths(
  state: StudioContextTabState,
  targetPath: string,
  isFolder: boolean,
): StudioContextTabState {
  const prefix = `${targetPath}/`;
  const matches = (p: string) => p === targetPath || (isFolder && p.startsWith(prefix));

  const nextTabs = state.openTabs.filter((p) => !matches(p));
  const nextActive =
    state.activeTab && matches(state.activeTab)
      ? nextTabs[0] ?? null
      : state.activeTab;

  const nextDrafts: Record<string, string> = {};
  for (const [k, v] of Object.entries(state.drafts)) {
    if (!matches(k)) nextDrafts[k] = v;
  }

  return {
    openTabs: nextTabs,
    activeTab: nextActive,
    drafts: nextDrafts,
  };
}

export interface ParsedDiagnosticLocation {
  stage?: string;
  filePath?: string;
  line?: number;
  column?: number;
}

export function parseDiagnosticErrorLocation(message: string): ParsedDiagnosticLocation {
  const m = /^(?:\[([^\]]+)\]\s*)?"([^"]+)"(?::(\d+)(?::(\d+))?)?/.exec(message.trim());
  if (!m) return {};
  return {
    stage: m[1],
    filePath: m[2],
    line: m[3] ? Number(m[3]) : undefined,
    column: m[4] ? Number(m[4]) : undefined,
  };
}
