import type { WorldWorkspaceData, WorldWorkspaceEntry } from '../core/types';

export interface WorkspaceTreeNode {
  entry: WorldWorkspaceEntry;
  name: string;
  children: WorkspaceTreeNode[];
}

export type WorkspaceFileCategory = 'js' | 'json' | 'text' | 'image' | 'model' | 'binary';

export const DEFAULT_WORLD_MAIN_TEMPLATE = `// World Entry Script for NOVERA
// Standard Three.js + JavaScript — import other files from your workspace with './...'
// Available on runtime: { THREE, scene, camera, renderer, controls, files, onUpdate, onDispose }

export function activate({ THREE, scene, onUpdate, onDispose }) {
  const group = new THREE.Group();
  group.name = 'WorldRoot';

  const sun = new THREE.DirectionalLight(0xfff5e4, 2.0);
  sun.position.set(16, 28, 18);
  group.add(sun);
  group.add(new THREE.HemisphereLight(0xa5c8ff, 0x1e222b, 0.75));

  const tower = new THREE.Mesh(
    new THREE.BoxGeometry(3, 8, 3),
    new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.45, metalness: 0.2 }),
  );
  tower.position.y = 4;
  group.add(tower);

  scene.add(group);

  onUpdate((delta) => {
    tower.rotation.y += delta * 0.35;
  });

  onDispose(() => {
    scene.remove(group);
  });
}
`;

const TEXT_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.json',
  '.txt',
  '.md',
  '.glsl',
  '.vert',
  '.frag',
  '.wgsl',
  '.obj',
  '.mtl',
  '.svg',
  '.csv',
  '.yaml',
  '.yml',
  '.xml',
  '.css',
  '.html',
]);

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
  '.avif',
  '.ico',
]);

const MODEL_EXTENSIONS = new Set(['.glb', '.gltf', '.fbx', '.obj', '.mtl', '.dae', '.stl']);

export function getFileExtension(path: string): string {
  const base = path.split('/').pop() ?? path;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot).toLowerCase() : '';
}

export function isTextImportableFile(path: string, mimeType = ''): boolean {
  const ext = getFileExtension(path);
  if (TEXT_EXTENSIONS.has(ext)) return true;
  if (mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType === 'application/javascript') {
    return true;
  }
  return false;
}

export function isJavaScriptEntryCandidate(path: string): boolean {
  const ext = getFileExtension(path);
  return ext === '.js' || ext === '.mjs';
}

export function classifyWorkspaceFile(
  path: string,
  encoding: 'text' | 'dataUrl' = 'text',
  mimeType = '',
): WorkspaceFileCategory {
  const ext = getFileExtension(path);
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return 'js';
  if (ext === '.json') return 'json';
  if (IMAGE_EXTENSIONS.has(ext) || (mimeType.startsWith('image/') && encoding === 'dataUrl')) {
    return 'image';
  }
  if (MODEL_EXTENSIONS.has(ext)) {
    return ext === '.obj' || ext === '.mtl' ? (encoding === 'dataUrl' ? 'model' : 'text') : 'model';
  }
  if (encoding === 'dataUrl') return 'binary';
  return 'text';
}

export function isCodeEditableEntry(entry: WorldWorkspaceEntry): boolean {
  if (entry.type !== 'file') return false;
  return (entry.encoding ?? 'text') === 'text';
}

export function normalizeWorkspacePath(raw: string): string | null {
  const cleaned = raw.replace(/\\/g, '/').trim().replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
  if (!cleaned) return null;
  const parts = cleaned.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return null;
  }
  return parts.join('/');
}

function ensureParentFolders(
  entries: Record<string, WorldWorkspaceEntry>,
  path: string,
  now: number,
): { ok: true } | { ok: false; error: string } {
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parentPath = parts.slice(0, i).join('/');
    const existing = entries[parentPath];
    if (existing) {
      if (existing.type !== 'folder') {
        return {
          ok: false,
          error: `Cannot place inside "${parentPath}" because a file with that name already exists.`,
        };
      }
    } else {
      entries[parentPath] = {
        path: parentPath,
        type: 'folder',
        updatedAt: now,
      };
    }
  }
  return { ok: true };
}

export function createWorkspaceFolder(
  workspace: WorldWorkspaceData,
  rawPath: string,
): { ok: true; workspace: WorldWorkspaceData; path: string } | { ok: false; error: string } {
  const clean = normalizeWorkspacePath(rawPath);
  if (!clean) {
    return { ok: false, error: 'Enter a valid folder name or path.' };
  }
  const nextEntries: Record<string, WorldWorkspaceEntry> = { ...workspace.entries };
  const existing = nextEntries[clean];
  if (existing) {
    if (existing.type === 'folder') {
      return { ok: true, workspace, path: clean };
    }
    return { ok: false, error: `A file already exists at "${clean}".` };
  }

  const now = Date.now();
  const parentCheck = ensureParentFolders(nextEntries, clean, now);
  if (!parentCheck.ok) return parentCheck;

  nextEntries[clean] = {
    path: clean,
    type: 'folder',
    updatedAt: now,
  };

  return {
    ok: true,
    path: clean,
    workspace: {
      ...workspace,
      entries: nextEntries,
    },
  };
}

export function createWorkspaceFile(
  workspace: WorldWorkspaceData,
  rawPath: string,
  options: {
    content?: string;
    encoding?: 'text' | 'dataUrl';
    mimeType?: string;
    size?: number;
    overwrite?: boolean;
    autoSelectEntry?: boolean;
  } = {},
): { ok: true; workspace: WorldWorkspaceData; path: string } | { ok: false; error: string } {
  const clean = normalizeWorkspacePath(rawPath);
  if (!clean) {
    return { ok: false, error: 'Enter a valid file name or path.' };
  }
  const nextEntries: Record<string, WorldWorkspaceEntry> = { ...workspace.entries };
  const existing = nextEntries[clean];
  if (existing) {
    if (existing.type === 'folder') {
      return { ok: false, error: `A folder already exists at "${clean}".` };
    }
    if (!options.overwrite) {
      return { ok: false, error: `File "${clean}" already exists.` };
    }
  }

  const now = Date.now();
  const parentCheck = ensureParentFolders(nextEntries, clean, now);
  if (!parentCheck.ok) return parentCheck;

  const encoding = options.encoding ?? 'text';
  const content =
    options.content ??
    (clean.endsWith('main.js') && isJavaScriptEntryCandidate(clean)
      ? DEFAULT_WORLD_MAIN_TEMPLATE
      : isJavaScriptEntryCandidate(clean)
        ? `// ${clean}\nexport function createPart(THREE) {\n  return new THREE.Group();\n}\n`
        : clean.toLowerCase().endsWith('.json')
          ? '{\n  \n}\n'
          : '');

  nextEntries[clean] = {
    path: clean,
    type: 'file',
    content,
    encoding,
    ...(options.mimeType ? { mimeType: options.mimeType } : {}),
    size: options.size ?? content.length,
    updatedAt: now,
  };

  let entryFile = workspace.entryFile;
  const baseName = clean.split('/').pop()?.toLowerCase() ?? '';
  const isConventionalEntry =
    baseName === 'main.js' || baseName === 'main.mjs' || baseName === 'index.js';
  if (
    !entryFile &&
    (options.autoSelectEntry === true || (options.autoSelectEntry !== false && isConventionalEntry))
  ) {
    entryFile = clean;
  }

  return {
    ok: true,
    path: clean,
    workspace: {
      entryFile,
      entries: nextEntries,
    },
  };
}

export function updateWorkspaceFileContent(
  workspace: WorldWorkspaceData,
  filePath: string,
  content: string,
): WorldWorkspaceData {
  const existing = workspace.entries[filePath];
  if (!existing || existing.type !== 'file') return workspace;
  if (existing.content === content) return workspace;
  return {
    ...workspace,
    entries: {
      ...workspace.entries,
      [filePath]: {
        ...existing,
        content,
        size: content.length,
        updatedAt: Date.now(),
      },
    },
  };
}

export function renameWorkspaceEntry(
  workspace: WorldWorkspaceData,
  oldPathRaw: string,
  newPathRaw: string,
): { ok: true; workspace: WorldWorkspaceData; newPath: string } | { ok: false; error: string } {
  const oldPath = normalizeWorkspacePath(oldPathRaw);
  const newPath = normalizeWorkspacePath(newPathRaw);
  if (!oldPath || !newPath) {
    return { ok: false, error: 'Enter a valid name.' };
  }
  const target = workspace.entries[oldPath];
  if (!target) {
    return { ok: false, error: `"${oldPath}" was not found.` };
  }
  if (oldPath === newPath) {
    return { ok: true, workspace, newPath };
  }
  if (target.type === 'folder' && newPath.startsWith(`${oldPath}/`)) {
    return { ok: false, error: 'Cannot move a folder inside itself.' };
  }
  if (workspace.entries[newPath]) {
    return { ok: false, error: `"${newPath}" already exists.` };
  }

  const now = Date.now();
  const nextEntries: Record<string, WorldWorkspaceEntry> = {};
  const oldPrefix = `${oldPath}/`;

  for (const [key, entry] of Object.entries(workspace.entries)) {
    if (key === oldPath) continue;
    if (target.type === 'folder' && key.startsWith(oldPrefix)) continue;
    nextEntries[key] = entry;
  }

  const parentCheck = ensureParentFolders(nextEntries, newPath, now);
  if (!parentCheck.ok) return parentCheck;

  nextEntries[newPath] = {
    ...target,
    path: newPath,
    updatedAt: now,
  };

  let nextEntryFile = workspace.entryFile;
  if (target.type === 'folder') {
    for (const [key, entry] of Object.entries(workspace.entries)) {
      if (key.startsWith(oldPrefix)) {
        const suffix = key.slice(oldPrefix.length);
        const movedPath = `${newPath}/${suffix}`;
        if (nextEntries[movedPath]) {
          return { ok: false, error: `Conflict moving "${movedPath}".` };
        }
        nextEntries[movedPath] = {
          ...entry,
          path: movedPath,
          updatedAt: now,
        };
      }
    }
    if (nextEntryFile && nextEntryFile.startsWith(oldPrefix)) {
      nextEntryFile = `${newPath}/${nextEntryFile.slice(oldPrefix.length)}`;
    }
  } else if (nextEntryFile === oldPath) {
    nextEntryFile = isJavaScriptEntryCandidate(newPath) ? newPath : null;
  }

  return {
    ok: true,
    newPath,
    workspace: {
      entryFile: nextEntryFile,
      entries: nextEntries,
    },
  };
}

export function deleteWorkspaceEntry(
  workspace: WorldWorkspaceData,
  targetPathRaw: string,
): WorldWorkspaceData {
  const targetPath = normalizeWorkspacePath(targetPathRaw);
  if (!targetPath || !workspace.entries[targetPath]) return workspace;

  const target = workspace.entries[targetPath];
  const prefix = `${targetPath}/`;
  const nextEntries: Record<string, WorldWorkspaceEntry> = {};

  for (const [key, entry] of Object.entries(workspace.entries)) {
    if (key === targetPath) continue;
    if (target.type === 'folder' && key.startsWith(prefix)) continue;
    nextEntries[key] = entry;
  }

  let nextEntryFile = workspace.entryFile;
  if (
    nextEntryFile &&
    (nextEntryFile === targetPath ||
      (target.type === 'folder' && nextEntryFile.startsWith(prefix)))
  ) {
    nextEntryFile = null;
  }

  return {
    entryFile: nextEntryFile,
    entries: nextEntries,
  };
}

export function setWorkspaceEntryFile(
  workspace: WorldWorkspaceData,
  entryPath: string | null,
): WorldWorkspaceData {
  if (!entryPath) {
    return { ...workspace, entryFile: null };
  }
  const clean = normalizeWorkspacePath(entryPath);
  if (!clean) return workspace;
  const entry = workspace.entries[clean];
  if (!entry || entry.type !== 'file') return workspace;
  return {
    ...workspace,
    entryFile: clean,
  };
}

export function listWorkspaceFolders(workspace: WorldWorkspaceData): string[] {
  return Object.values(workspace.entries)
    .filter((e) => e.type === 'folder')
    .map((e) => e.path)
    .sort((a, b) => a.localeCompare(b));
}

export function moveWorkspaceEntry(
  workspace: WorldWorkspaceData,
  sourcePathRaw: string,
  targetFolderRaw: string,
): { ok: true; workspace: WorldWorkspaceData; newPath: string } | { ok: false; error: string } {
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
  return renameWorkspaceEntry(workspace, sourcePath, nextPath);
}

export function getEntryCandidateFiles(workspace: WorldWorkspaceData): string[] {
  return Object.values(workspace.entries)
    .filter((e) => e.type === 'file' && isJavaScriptEntryCandidate(e.path))
    .map((e) => e.path)
    .sort((a, b) => a.localeCompare(b));
}

export function buildWorkspaceTree(
  entries: Record<string, WorldWorkspaceEntry>,
): WorkspaceTreeNode[] {
  const nodeMap = new Map<string, WorkspaceTreeNode>();
  const sortedPaths = Object.keys(entries).sort((a, b) => a.localeCompare(b));

  for (const path of sortedPaths) {
    const entry = entries[path];
    const name = path.split('/').pop() ?? path;
    nodeMap.set(path, { entry, name, children: [] });
  }

  const roots: WorkspaceTreeNode[] = [];
  for (const path of sortedPaths) {
    const node = nodeMap.get(path)!;
    const lastSlash = path.lastIndexOf('/');
    if (lastSlash === -1) {
      roots.push(node);
    } else {
      const parentPath = path.slice(0, lastSlash);
      const parentNode = nodeMap.get(parentPath);
      if (parentNode) {
        parentNode.children.push(node);
      } else {
        roots.push(node);
      }
    }
  }

  const sortNodes = (list: WorkspaceTreeNode[]) => {
    list.sort((a, b) => {
      if (a.entry.type !== b.entry.type) {
        return a.entry.type === 'folder' ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
    for (const item of list) {
      if (item.children.length > 0) {
        sortNodes(item.children);
      }
    }
  };

  sortNodes(roots);
  return roots;
}

export function formatBytes(bytes: number | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
