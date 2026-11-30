// IndexedDB on the phone: the offline copy of the app's data (kv) and the write queue
// (outbox, dead). Falls back to memory where IndexedDB is unavailable (private browsing on
// old Safari), which still works but doesn't survive a reload.
import type { DeadOp, OutboxStore, QueuedOp } from "./outbox.ts";
import { MemoryStore } from "./outbox.ts";

const NAME = "stal";
const VERSION = 1;
let dbPromise: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
	if (typeof indexedDB === "undefined") return Promise.resolve(null);
	dbPromise ??= new Promise((resolve) => {
		const req = indexedDB.open(NAME, VERSION);
		req.onupgradeneeded = () => {
			const db = req.result;
			if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
			if (!db.objectStoreNames.contains("outbox"))
				db.createObjectStore("outbox", { keyPath: "opId" });
			if (!db.objectStoreNames.contains("dead"))
				db.createObjectStore("dead", { keyPath: "opId" });
		};
		req.onsuccess = () => {
			// Ask the browser not to evict this origin's data under storage pressure.
			void navigator.storage?.persist?.().catch(() => {});
			resolve(req.result);
		};
		req.onerror = () => resolve(null);
		req.onblocked = () => resolve(null);
	});
	return dbPromise;
}

function done<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

async function run<T>(
	store: string,
	mode: IDBTransactionMode,
	fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
	const db = await open();
	if (!db) throw new Error("IndexedDB unavailable");
	const tx = db.transaction(store, mode);
	const result = await done(fn(tx.objectStore(store)));
	if (mode === "readwrite")
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error);
		});
	return result;
}

const memoryKv = new Map<string, unknown>();

export async function kvGet<T>(key: string): Promise<T | undefined> {
	if (!(await open())) return memoryKv.get(key) as T | undefined;
	return (await run("kv", "readonly", (s) => s.get(key))) as T | undefined;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
	if (!(await open())) {
		memoryKv.set(key, value);
		return;
	}
	await run("kv", "readwrite", (s) => s.put(value, key));
}

export async function kvDelete(key: string): Promise<void> {
	if (!(await open())) {
		memoryKv.delete(key);
		return;
	}
	await run("kv", "readwrite", (s) => s.delete(key));
}

const memory = new MemoryStore();

export const idbOutboxStore: OutboxStore = {
	async list() {
		if (!(await open())) return memory.list();
		return (await run("outbox", "readonly", (s) => s.getAll())) as QueuedOp[];
	},
	async put(op) {
		if (!(await open())) return memory.put(op);
		await run("outbox", "readwrite", (s) => s.put(op));
	},
	async remove(opId) {
		if (!(await open())) return memory.remove(opId);
		await run("outbox", "readwrite", (s) => s.delete(opId));
	},
	async putDead(op) {
		if (!(await open())) return memory.putDead(op);
		await run("dead", "readwrite", (s) => s.put(op));
	},
	async listDead() {
		if (!(await open())) return memory.listDead();
		return (await run("dead", "readonly", (s) => s.getAll())) as DeadOp[];
	},
	async removeDead(opId) {
		if (!(await open())) return memory.removeDead(opId);
		await run("dead", "readwrite", (s) => s.delete(opId));
	},
	async clear() {
		await memory.clear();
		if (!(await open())) return;
		await run("outbox", "readwrite", (s) => s.clear());
		await run("dead", "readwrite", (s) => s.clear());
	},
};

/** Wipe everything this device keeps: the offline copy and the write queue. */
export async function clearLocalData(): Promise<void> {
	memoryKv.clear();
	await idbOutboxStore.clear();
	if (await open()) await run("kv", "readwrite", (s) => s.clear());
}
