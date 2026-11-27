import type { StoredExtension } from './ExtensionTypes';

const DB_NAME = 'novera-extensions-db';
const DB_VERSION = 2;
const STORE_EXTENSIONS = 'extensions';
const LS_FALLBACK_KEY = 'novera_extensions_v2';

function openExtDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_EXTENSIONS)) {
        db.createObjectStore(STORE_EXTENSIONS, { keyPath: 'manifest.id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open Extensions IndexedDB'));
  });
}

function readLsMirror(): StoredExtension[] {
  try {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredExtension[]) : [];
  } catch {
    return [];
  }
}

function writeLsMirror(items: StoredExtension[]): void {
  try {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(items));
  } catch {
    // Ignore quota issues
  }
}

export class ExtensionStorage {
  async listAll(): Promise<StoredExtension[]> {
    try {
      const db = await openExtDb();
      const rows = await new Promise<StoredExtension[]>((resolve, reject) => {
        const tx = db.transaction(STORE_EXTENSIONS, 'readonly');
        const req = tx.objectStore(STORE_EXTENSIONS).getAll();
        req.onsuccess = () => resolve((req.result as StoredExtension[]) || []);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return rows.filter((r) => r && r.manifest && r.files);
    } catch {
      return readLsMirror().filter((r) => r && r.manifest && r.files);
    }
  }

  async save(pkg: StoredExtension): Promise<void> {
    const clean: StoredExtension = {
      ...pkg,
      updatedAt: Date.now(),
    };

    try {
      const db = await openExtDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_EXTENSIONS, 'readwrite');
        tx.objectStore(STORE_EXTENSIONS).put(clean);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Fallback to localStorage mirror below
    }

    try {
      const lsCompact: StoredExtension = {
        ...clean,
        versions: clean.versions.slice(0, 1),
      };
      const existing = readLsMirror().filter((x) => x.manifest.id !== clean.manifest.id);
      existing.push(lsCompact);
      writeLsMirror(existing);
    } catch {
      // Ignore quota issues
    }
  }

  async remove(id: string): Promise<void> {
    writeLsMirror(readLsMirror().filter((x) => x.manifest.id !== id));
    try {
      const db = await openExtDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_EXTENSIONS, 'readwrite');
        tx.objectStore(STORE_EXTENSIONS).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // ignore
    }
  }
}
