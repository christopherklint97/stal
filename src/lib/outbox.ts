// The offline write queue. Every change to a workout is stored here (IndexedDB on the phone)
// before anything else happens, then sent to /api/sync in order. Pure logic over an injected
// store and transport so it can be tested without a browser.
//
// Never lose a set:
// - An op leaves the queue only when the server answered "ok" for exactly that op.
// - Several pending writes to the same row collapse into one (the latest row), keeping the
//   first one's place in line so parents still go before children. The merged op gets a new
//   id, so an "ok" for an older in-flight copy can't remove the newer row.
// - Ops the server can never apply ("rejected") move to a dead-letter store, kept on the
//   phone and shown in Settings, rather than being dropped.
// - Every op carries the id of the account that made it. A batch is sent with that id and the
//   server refuses it if the signed-in account is someone else (one phone, two accounts):
//   one person's queued sets can never land in the other's log.
import { uuidv7 } from "./ids.ts";
import {
	type OpKind,
	type OpResult,
	SYNC_BATCH_MAX,
	type SyncOp,
	type SyncResponse,
} from "./sync-ops.ts";

export type QueuedOp = SyncOp & {
	seq: number;
	queuedAt: number;
	/** The account that made the change ("" for ops queued before accounts existed). */
	userId: string;
};
export type DeadOp = QueuedOp & { error: string; failedAt: number };

export interface OutboxStore {
	list(): Promise<QueuedOp[]>;
	put(op: QueuedOp): Promise<void>;
	remove(opId: string): Promise<void>;
	putDead(op: DeadOp): Promise<void>;
	listDead(): Promise<DeadOp[]>;
	removeDead(opId: string): Promise<void>;
	clear(): Promise<void>;
}

export type Transport = (
	ops: SyncOp[],
	userId: string,
) => Promise<SyncResponse>;

const keyOf = (kind: OpKind, rowId: string) => `${kind}:${rowId}`;

/** Serialises store access so enqueue and flush never interleave half-way. */
export class Outbox {
	private chain: Promise<unknown> = Promise.resolve();
	constructor(
		private store: OutboxStore,
		/** The signed-in account; changes are stamped with it. */
		private userOf: () => string | null,
		private now: () => number = Date.now,
	) {}

	private locked<T>(fn: () => Promise<T>): Promise<T> {
		const next = this.chain.then(fn, fn);
		this.chain = next.catch(() => {});
		return next;
	}

	enqueue(kind: OpKind, row: SyncOp["row"]): Promise<void> {
		const userId = this.userOf();
		if (!userId) return Promise.reject(new Error("not signed in"));
		return this.locked(async () => {
			const pending = await this.store.list();
			const same = pending.find(
				(p) =>
					p.userId === userId &&
					keyOf(p.kind, p.row.id) === keyOf(kind, row.id),
			);
			const seq =
				same?.seq ?? pending.reduce((m, p) => Math.max(m, p.seq), 0) + 1;
			if (same) await this.store.remove(same.opId);
			await this.store.put({
				opId: uuidv7(this.now()),
				kind,
				row,
				seq,
				queuedAt: this.now(),
				userId,
			} as QueuedOp);
		});
	}

	pending(): Promise<QueuedOp[]> {
		return this.locked(() => this.sorted());
	}

	private async sorted() {
		return (await this.store.list()).sort((a, b) => a.seq - b.seq);
	}

	/**
	 * Send what is queued, in batches. Throws on network or server failure (the caller backs
	 * off and retries); ops stay queued. Returns how many were confirmed and rejected, and the
	 * ids of rows whose write the server skipped because its copy was newer or deleted (`stale`).
	 */
	async flush(send: Transport): Promise<{
		sent: number;
		rejected: number;
		left: number;
		stale: string[];
	}> {
		let sent = 0;
		let rejected = 0;
		const stale: string[] = [];
		for (;;) {
			const queue = await this.locked(() => this.sorted());
			if (queue.length === 0) return { sent, rejected, left: 0, stale };
			// One account per batch: the first op's, then the ops after it with the same one.
			const owner = (queue[0] as QueuedOp).userId;
			const batch: QueuedOp[] = [];
			for (const op of queue) {
				if (op.userId !== owner || batch.length >= SYNC_BATCH_MAX) break;
				batch.push(op);
			}
			const res = await send(
				batch.map(({ opId, kind, row }) => ({ opId, kind, row }) as SyncOp),
				owner,
			);
			const byId = new Map<string, OpResult>(
				res.results.map((r) => [r.opId, r]),
			);
			let progressed = false;
			await this.locked(async () => {
				const current = new Map(
					(await this.store.list()).map((o) => [o.opId, o]),
				);
				for (const op of batch) {
					const r = byId.get(op.opId);
					// Rewritten while in flight: its newer copy has another opId and stays.
					if (!r || !current.has(op.opId)) continue;
					if (r.status === "ok") {
						await this.store.remove(op.opId);
						if (r.stale) stale.push(op.row.id);
						sent++;
						progressed = true;
					} else if (r.status === "rejected") {
						await this.store.putDead({
							...op,
							error: r.error,
							failedAt: this.now(),
						});
						await this.store.remove(op.opId);
						rejected++;
						progressed = true;
					}
				}
			});
			const left = (await this.locked(() => this.store.list())).length;
			if (!progressed) return { sent, rejected, left, stale };
		}
	}

	dead(): Promise<DeadOp[]> {
		return this.locked(() => this.store.listDead());
	}

	/** Forget every queued and dead op (logout, or another account signed in). */
	clear(): Promise<void> {
		return this.locked(() => this.store.clear());
	}

	/** Ops queued before accounts existed belong to the first account that signs in here. */
	adopt(userId: string): Promise<number> {
		return this.locked(async () => {
			let n = 0;
			for (const op of await this.store.list())
				if (!op.userId) {
					await this.store.put({ ...op, userId });
					n++;
				}
			for (const op of await this.store.listDead())
				if (!op.userId) await this.store.putDead({ ...op, userId });
			return n;
		});
	}

	/** Put dead ops back in the queue (e.g. after a server fix). */
	retryDead(): Promise<void> {
		return this.locked(async () => {
			const dead = await this.store.listDead();
			const maxSeq = (await this.store.list()).reduce(
				(m, p) => Math.max(m, p.seq),
				0,
			);
			for (const [i, d] of dead.sort((a, b) => a.seq - b.seq).entries()) {
				const { error: _e, failedAt: _f, ...op } = d;
				await this.store.put({
					...op,
					opId: uuidv7(this.now()),
					seq: maxSeq + i + 1,
				});
				await this.store.removeDead(d.opId);
			}
		});
	}
}

/** In-memory store for tests and for browsers without IndexedDB. */
export class MemoryStore implements OutboxStore {
	ops = new Map<string, QueuedOp>();
	deadOps = new Map<string, DeadOp>();
	async list() {
		return [...this.ops.values()];
	}
	async put(op: QueuedOp) {
		this.ops.set(op.opId, structuredClone(op));
	}
	async remove(opId: string) {
		this.ops.delete(opId);
	}
	async putDead(op: DeadOp) {
		this.deadOps.set(op.opId, structuredClone(op));
	}
	async listDead() {
		return [...this.deadOps.values()];
	}
	async removeDead(opId: string) {
		this.deadOps.delete(opId);
	}
	async clear() {
		this.ops.clear();
		this.deadOps.clear();
	}
}
