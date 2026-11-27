import type { ProjectDocument } from '../core/types';
import { migrateAndNormalizeProject } from './ProjectSchema';

const DB_NAME = 'novera-projects-db';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_BACKUPS = 'backups';
const AUTOSAVE_LS_KEY = 'novera_autosave_v2';
const MAX_BACKUPS = 8;

export interface ProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
  objectCount: number;
  fileCount: number;
  extensionCount: number;
}

export interface ProjectBackupRecord {
  backupId: string;
  projectId: string;
  projectName: string;
  savedAt: string;
  reason: 'autosave' | 'manual' | 'pre-load';
  document: ProjectDocument;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BACKUPS)) {
        db.createObjectStore(STORE_BACKUPS, { keyPath: 'backupId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

export class ProjectStorage {
  async saveProject(doc: ProjectDocument): Promise<void> {
    const normalized = migrateAndNormalizeProject({
      ...doc,
      updatedAt: new Date().toISOString(),
    });

    try {
      // Avoid synchronous multi-megabyte JSON.stringify blocking the main thread or exceeding quota;
      // IndexedDB stores the full document (including workspace assets) while localStorage keeps a compact mirror.
      const compactFallback = () => {
        const strippedEntries: typeof normalized.workspace.entries = {};
        for (const [k, entry] of Object.entries(normalized.workspace.entries)) {
          strippedEntries[k] =
            entry.encoding === 'dataUrl'
              ? { ...entry, content: '' }
              : entry;
        }
        return JSON.stringify({
          ...normalized,
          sceneObjects: [],
          embeddedExtensions: undefined,
          workspace: { ...normalized.workspace, entries: strippedEntries },
        });
      };

      let approxWorkspaceChars = 0;
      for (const entry of Object.values(normalized.workspace.entries)) {
        if (entry.type === 'file' && entry.content) {
          approxWorkspaceChars += entry.content.length;
          if (approxWorkspaceChars > 400_000) break;
        }
      }

      if (normalized.sceneObjects.length <= 25 && approxWorkspaceChars <= 400_000) {
        const serialized = JSON.stringify(normalized);
        if (serialized.length <= 512_000) {
          localStorage.setItem(AUTOSAVE_LS_KEY, serialized);
        } else {
          localStorage.setItem(AUTOSAVE_LS_KEY, compactFallback());
        }
      } else {
        localStorage.setItem(AUTOSAVE_LS_KEY, compactFallback());
      }
    } catch {
      // Ignore quota errors; IndexedDB holds full copy
    }

    try {
      const db = await openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_PROJECTS, 'readwrite');
        tx.objectStore(STORE_PROJECTS).put(normalized);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // localStorage fallback holds active copy
    }
  }

  async saveBackup(
    doc: ProjectDocument,
    reason: ProjectBackupRecord['reason'] = 'autosave',
  ): Promise<void> {
    const normalized = migrateAndNormalizeProject(doc);
    const record: ProjectBackupRecord = {
      backupId: `bkp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      projectId: normalized.id,
      projectName: normalized.name,
      savedAt: new Date().toISOString(),
      reason,
      document: normalized,
    };

    try {
      const db = await openDatabase();
      const existing = await this.listBackupsFromDb(db);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_BACKUPS, 'readwrite');
        const store = tx.objectStore(STORE_BACKUPS);
        store.put(record);
        const sorted = existing.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
        for (let i = MAX_BACKUPS - 1; i < sorted.length; i++) {
          store.delete(sorted[i].backupId);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Best-effort backups
    }
  }

  private listBackupsFromDb(db: IDBDatabase): Promise<ProjectBackupRecord[]> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BACKUPS, 'readonly');
      const req = tx.objectStore(STORE_BACKUPS).getAll();
      req.onsuccess = () => resolve((req.result as ProjectBackupRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
  }

  async listBackups(): Promise<ProjectBackupRecord[]> {
    try {
      const db = await openDatabase();
      const all = await this.listBackupsFromDb(db);
      db.close();
      return all.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    } catch {
      return [];
    }
  }

  async listProjects(): Promise<ProjectSummary[]> {
    try {
      const db = await openDatabase();
      const all = await new Promise<ProjectDocument[]>((resolve, reject) => {
        const tx = db.transaction(STORE_PROJECTS, 'readonly');
        const req = tx.objectStore(STORE_PROJECTS).getAll();
        req.onsuccess = () => resolve((req.result as ProjectDocument[]) || []);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return all
        .map((d) => ({
          id: d.id,
          name: d.name,
          updatedAt: d.updatedAt,
          objectCount: d.sceneObjects?.length ?? 0,
          fileCount: Object.values(d.workspace?.entries ?? {}).filter((e) => e.type === 'file').length,
          extensionCount: d.extensionStates?.length ?? 0,
        }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    } catch {
      return [];
    }
  }

  async loadProject(id: string): Promise<ProjectDocument | null> {
    try {
      const db = await openDatabase();
      const found = await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(STORE_PROJECTS, 'readonly');
        const req = tx.objectStore(STORE_PROJECTS).get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (!found) return null;
      return migrateAndNormalizeProject(found);
    } catch {
      return null;
    }
  }

  loadLastAutosave(): ProjectDocument | null {
    try {
      const raw = localStorage.getItem(AUTOSAVE_LS_KEY);
      if (!raw) return null;
      return migrateAndNormalizeProject(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async deleteProject(id: string): Promise<void> {
    try {
      const db = await openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_PROJECTS, 'readwrite');
        tx.objectStore(STORE_PROJECTS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // ignore
    }
  }

  serializeToJsonString(doc: ProjectDocument): string {
    return JSON.stringify(migrateAndNormalizeProject(doc), null, 2);
  }

  parseFromJsonString(json: string): ProjectDocument {
    const parsed = JSON.parse(json);
    return migrateAndNormalizeProject(parsed);
  }
}
