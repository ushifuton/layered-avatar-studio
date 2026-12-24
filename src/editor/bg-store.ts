// Imported background pictures, kept in this browser (IndexedDB) until they are deleted. Shared by all models; the files
// they came from are not needed any more. Never used by the OBS page (?ui=0).
export interface StoredPicture { id: number; name: string; blob: Blob }

const DB = 'las', STORE = 'backgrounds';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Runs one request and waits until it is really written. */
async function run<T>(mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode), r = ask(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onabort = t.onerror = () => reject(t.error ?? r.error); // e.g. the disk quota
    });
  } finally { db.close(); }
}

/** In the order they were imported. */
export const storedPictures = (): Promise<StoredPicture[]> => run('readonly', s => s.getAll() as IDBRequest<StoredPicture[]>);
export const storePicture = async (name: string, blob: Blob): Promise<number> => (await run('readwrite', s => s.add({ name, blob }))) as number;
export const deletePicture = (id: number): Promise<undefined> => run('readwrite', s => s.delete(id));
