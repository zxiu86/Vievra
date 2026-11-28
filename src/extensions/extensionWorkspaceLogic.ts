import type { WorldWorkspaceEntry } from '../core/types';
import {
  buildWorkspaceTree,
  isJavaScriptEntryCandidate,
  normalizeWorkspacePath,
  type WorkspaceTreeNode,
} from '../world/workspaceLogic';
import { inferFileKind } from './ExtensionRunner';
import type { ExtensionFile } from './ExtensionTypes';

export interface ExtensionWorkspaceSnapshot {
  entry: string;
  files: Record<string, ExtensionFile>;
  folders: string[];
}

function collectImplicitParentFolders(paths: Iterable<string>, out: Set<string>): void {
  for (const raw of paths) {
    const clean = normalizeWorkspacePath(raw);
    if (!clean) continue;
    const parts = clean.split('/');
    for (let i = 1; i < parts.length; i++) {
      out.add(parts.slice(0, i).join('/'));
    }
  }
}

export function normalizeExtensionWorkspace(
  files: Record<string, ExtensionFile>,
  folders: string[] = [],
  entry = 'index.js',
): ExtensionWorkspaceSnapshot {
  const cleanFiles: Record<string, ExtensionFile> = {};
  const folderSet = new Set<string>();

  for (const [k, f] of Object.entries(files)) {
    const clean = normalizeWorkspacePath(f.path || k);
    if (!clean) continue;
    cleanFiles[clean] = {
      ...f,
      path: clean,
      kind: f.kind ?? inferFileKind(clean),
    };
  }

  for (const rawFolder of folders) {
    const cleanFolder = normalizeWorkspacePath(rawFolder);
    if (cleanFolder && !cleanFiles[cleanFolder]) {
      folderSet.add(cleanFolder);
    }
  }

  collectImplicitParentFolders(Object.keys(cleanFiles), folderSet);
  collectImplicitParentFolders(Array.from(folderSet), folderSet);

  const cleanEntry = normalizeWorkspacePath(entry) ?? entry;
  return {
    entry: cleanEntry,
    files: cleanFiles,
    folders: Array.from(folderSet).sort((a, b) => a.localeCompare(b)),
  };
}

export function createExtensionFolder(
  ws: ExtensionWorkspaceSnapshot,
  rawPath: string,
): { ok: true; workspace: ExtensionWorkspaceSnapshot; path: string } | { ok: false; error: string } {
  const clean = normalizeWorkspacePath(rawPath);
  if (!clean) {
    return { ok: false, error: 'Enter a valid folder name or path.' };
  }
  const norm = normalizeExtensionWorkspace(ws.files, ws.folders, ws.entry);
  if (norm.files[clean]) {
    return { ok: false, error: `A file already exists at "${clean}".` };
  }
  const parts = clean.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/');
    if (norm.files[parent]) {
      return {
        ok: false,
        error: `Cannot create folder inside file "${parent}".`,
      };
    }
  }
  const folderSet = new Set(norm.folders);
  for (let i = 1; i <= parts.length; i++) {
    folderSet.add(parts.slice(0, i).join('/'));
  }
  return {
    ok: true,
    path: clean,
    workspace: {
      entry: norm.entry,
      files: norm.files,
      folders: Array.from(folderSet).sort((a, b) => a.localeCompare(b)),
    },
  };
}

export function createExtensionFile(
  ws: ExtensionWorkspaceSnapshot,
  rawPath: string,
  options: { content?: string; overwrite?: boolean } = {},
): { ok: true; workspace: ExtensionWorkspaceSnapshot; path: string } | { ok: false; error: string } {
  const clean = normalizeWorkspacePath(rawPath);
  if (!clean) {
    return { ok: false, error: 'Enter a valid file name or path.' };
  }
  const norm = normalizeExtensionWorkspace(ws.files, ws.folders, ws.entry);
  if (norm.folders.includes(clean)) {
    return { ok: false, error: `A folder already exists at "${clean}".` };
  }
  if (norm.files[clean] && !options.overwrite) {
    return { ok: false, error: `File "${clean}" already exists.` };
  }
  const parts = clean.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/');
    if (norm.files[parent]) {
      return {
        ok: false,
        error: `Cannot place inside "${parent}" because a file with that name already exists.`,
      };
    }
  }

  const kind = inferFileKind(clean);
  const content =
    options.content ??
    (kind === 'js'
      ? `// ${clean}\nexport function createModule(THREE) {\n  return new THREE.Group();\n}\n`
      : kind === 'json'
        ? '{\n  \n}\n'
        : '');

  const nextFiles = {
    ...norm.files,
    [clean]: {
      path: clean,
      content,
      kind,
      updatedAt: Date.now(),
    },
  };
  const updated = normalizeExtensionWorkspace(nextFiles, norm.folders, norm.entry);
  return { ok: true, path: clean, workspace: updated };
}

export function updateExtensionFileContent(
  ws: ExtensionWorkspaceSnapshot,
  filePath: string,
  content: string,
): ExtensionWorkspaceSnapshot {
  const existing = ws.files[filePath];
  if (!existing || existing.content === content) return ws;
  return {
    ...ws,
    files: {
      ...ws.files,
      [filePath]: {
        ...existing,
        content,
        updatedAt: Date.now(),
      },
    },
  };
}

export function renameExtensionEntry(
  ws: ExtensionWorkspaceSnapshot,
  oldPathRaw: string,
  newPathRaw: string,
): { ok: true; workspace: ExtensionWorkspaceSnapshot; newPath: string } | { ok: false; error: string } {
  const oldPath = normalizeWorkspacePath(oldPathRaw);
  const newPath = normalizeWorkspacePath(newPathRaw);
  if (!oldPath || !newPath) {
    return { ok: false, error: 'Enter a valid name or path.' };
  }
  const norm = normalizeExtensionWorkspace(ws.files, ws.folders, ws.entry);
  const isFile = Boolean(norm.files[oldPath]);
  const isFolder = norm.folders.includes(oldPath);
  if (!isFile && !isFolder) {
    return { ok: false, error: `"${oldPath}" was not found.` };
  }
  if (oldPath === newPath) {
    return { ok: true, workspace: norm, newPath };
  }
  if (isFolder && newPath.startsWith(`${oldPath}/`)) {
    return { ok: false, error: 'Cannot move a folder inside itself.' };
  }
  if (norm.files[newPath] || norm.folders.includes(newPath)) {
    return { ok: false, error: `"${newPath}" already exists.` };
  }

  const parts = newPath.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parent = parts.slice(0, i).join('/');
    if (norm.files[parent]) {
      return { ok: false, error: `Cannot place inside file "${parent}".` };
    }
  }

  const now = Date.now();
  const oldPrefix = `${oldPath}/`;
  const nextFiles: Record<string, ExtensionFile> = {};
  const nextFolders = new Set<string>();
  let nextEntry = norm.entry;

  if (isFile) {
    for (const [k, f] of Object.entries(norm.files)) {
      if (k === oldPath) continue;
      nextFiles[k] = f;
    }
    nextFiles[newPath] = {
      ...norm.files[oldPath],
      path: newPath,
      kind: inferFileKind(newPath),
      updatedAt: now,
    };
    for (const folder of norm.folders) {
      nextFolders.add(folder);
    }
    if (nextEntry === oldPath) {
      nextEntry = newPath;
    }
  } else {
    for (const [k, f] of Object.entries(norm.files)) {
      if (k.startsWith(oldPrefix)) {
        const moved = `${newPath}/${k.slice(oldPrefix.length)}`;
        if (norm.files[moved]) {
          return { ok: false, error: `Conflict moving "${moved}".` };
        }
        nextFiles[moved] = { ...f, path: moved, updatedAt: now };
      } else {
        nextFiles[k] = f;
      }
    }
    for (const folder of norm.folders) {
      if (folder === oldPath) {
        nextFolders.add(newPath);
      } else if (folder.startsWith(oldPrefix)) {
        nextFolders.add(`${newPath}/${folder.slice(oldPrefix.length)}`);
      } else {
        nextFolders.add(folder);
      }
    }
    if (nextEntry === oldPath || nextEntry.startsWith(oldPrefix)) {
      nextEntry = `${newPath}/${nextEntry.slice(oldPrefix.length)}`;
    }
  }

  const updated = normalizeExtensionWorkspace(nextFiles, Array.from(nextFolders), nextEntry);
  return { ok: true, workspace: updated, newPath };
}

export function moveExtensionEntry(
  ws: ExtensionWorkspaceSnapshot,
  sourcePathRaw: string,
  targetFolderRaw: string,
): { ok: true; workspace: ExtensionWorkspaceSnapshot; newPath: string } | { ok: false; error: string } {
  const sourcePath = normalizeWorkspacePath(sourcePathRaw);
  if (!sourcePath) {
    return { ok: false, error: 'Invalid source path.' };
  }
  const baseName = sourcePath.split('/').pop() ?? sourcePath;
  const cleanFolder = targetFolderRaw.trim() ? normalizeWorkspacePath(targetFolderRaw) : '';
  if (cleanFolder === null) {
    return { ok: false, error: 'Invalid target folder.' };
  }
  const nextPath = cleanFolder ? `${cleanFolder}/${baseName}` : baseName;
  return renameExtensionEntry(ws, sourcePath, nextPath);
}

export function deleteExtensionEntry(
  ws: ExtensionWorkspaceSnapshot,
  targetPathRaw: string,
): ExtensionWorkspaceSnapshot {
  const targetPath = normalizeWorkspacePath(targetPathRaw);
  if (!targetPath) return ws;
  const norm = normalizeExtensionWorkspace(ws.files, ws.folders, ws.entry);
  const isFile = Boolean(norm.files[targetPath]);
  const isFolder = norm.folders.includes(targetPath);
  if (!isFile && !isFolder) return norm;

  const prefix = `${targetPath}/`;
  const nextFiles: Record<string, ExtensionFile> = {};
  for (const [k, f] of Object.entries(norm.files)) {
    if (k === targetPath) continue;
    if (isFolder && k.startsWith(prefix)) continue;
    nextFiles[k] = f;
  }
  const nextFolders = norm.folders.filter(
    (f) => f !== targetPath && !(isFolder && f.startsWith(prefix)),
  );

  let nextEntry = norm.entry;
  if (nextEntry === targetPath || (isFolder && nextEntry.startsWith(prefix))) {
    const candidates = Object.keys(nextFiles).filter(isJavaScriptEntryCandidate).sort();
    nextEntry = candidates[0] ?? Object.keys(nextFiles).sort()[0] ?? 'index.js';
  }

  return normalizeExtensionWorkspace(nextFiles, nextFolders, nextEntry);
}

export function buildExtensionTree(ws: ExtensionWorkspaceSnapshot): WorkspaceTreeNode[] {
  const norm = normalizeExtensionWorkspace(ws.files, ws.folders, ws.entry);
  const entries: Record<string, WorldWorkspaceEntry> = {};

  for (const folder of norm.folders) {
    entries[folder] = {
      path: folder,
      type: 'folder',
      updatedAt: 0,
    };
  }
  for (const [path, file] of Object.entries(norm.files)) {
    entries[path] = {
      path,
      type: 'file',
      content: file.content,
      encoding: 'text',
      size: file.content.length,
      updatedAt: file.updatedAt,
    };
  }

  return buildWorkspaceTree(entries);
}

export function getExtensionEntryCandidates(ws: ExtensionWorkspaceSnapshot): string[] {
  return Object.keys(ws.files)
    .filter((p) => isJavaScriptEntryCandidate(p))
    .sort((a, b) => a.localeCompare(b));
}

export function listExtensionFolders(ws: ExtensionWorkspaceSnapshot): string[] {
  return normalizeExtensionWorkspace(ws.files, ws.folders, ws.entry).folders;
}
