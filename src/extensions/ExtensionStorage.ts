import type { StoredExtensionPackage } from './ExtensionAPI';

const DB_NAME = 'novera-extensions-db';
const DB_VERSION = 1;
const STORE_EXTENSIONS = 'extensions';
const LS_FALLBACK_KEY = 'novera_saved_extensions_v1';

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

function readLsMirror(): StoredExtensionPackage[] {
  try {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredExtensionPackage[]) : [];
  } catch {
    return [];
  }
}

function writeLsMirror(items: StoredExtensionPackage[]): void {
  try {
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota issues
  }
}

/**
 * Separate IndexedDB persistence for extension files & source code.
 * Architecturally isolated from ProjectStorage so world content and extension
 * code files remain independent.
 */
export class ExtensionStorage {
  async listAll(): Promise<StoredExtensionPackage[]> {
    try {
      const db = await openExtDb();
      const rows = await new Promise<StoredExtensionPackage[]>((resolve, reject) => {
        const tx = db.transaction(STORE_EXTENSIONS, 'readonly');
        const req = tx.objectStore(STORE_EXTENSIONS).getAll();
        req.onsuccess = () => resolve((req.result as StoredExtensionPackage[]) || []);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return rows;
    } catch {
      return readLsMirror();
    }
  }

  async save(pkg: StoredExtensionPackage): Promise<void> {
    const clean: StoredExtensionPackage = {
      ...structuredClone(pkg),
      updatedAt: Date.now(),
    };

    const existing = readLsMirror().filter((x) => x.manifest.id !== clean.manifest.id);
    existing.push(clean);
    writeLsMirror(existing);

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
      // localStorage mirror already saved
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
