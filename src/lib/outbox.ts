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
import { uuidv7 } from "./ids.ts";
import {
	type OpKind,
	type OpResult,
	SYNC_BATCH_MAX,
	type SyncOp,
	type SyncResponse,
} from "./sync-ops.ts";

export type QueuedOp = SyncOp & { seq: number; queuedAt: number };
export type DeadOp = QueuedOp & { error: string; failedAt: number };

export interface OutboxStore {
	list(): Promise<QueuedOp[]>;
	put(op: QueuedOp): Promise<void>;
	remove(opId: string): Promise<void>;
	putDead(op: DeadOp): Promise<void>;
	listDead(): Promise<DeadOp[]>;
	removeDead(opId: string): Promise<void>;
}

export type Transport = (ops: SyncOp[]) => Promise<SyncResponse>;

const keyOf = (kind: OpKind, rowId: string) => `${kind}:${rowId}`;

/** Serialises store access so enqueue and flush never interleave half-way. */
export class Outbox {
	private chain: Promise<unknown> = Promise.resolve();
	constructor(
		private store: OutboxStore,
		private now: () => number = Date.now,
	) {}

	private locked<T>(fn: () => Promise<T>): Promise<T> {
		const next = this.chain.then(fn, fn);
		this.chain = next.catch(() => {});
		return next;
	}

	enqueue(kind: OpKind, row: SyncOp["row"]): Promise<void> {
		return this.locked(async () => {
			const pending = await this.store.list();
			const same = pending.find(
				(p) => keyOf(p.kind, p.row.id) === keyOf(kind, row.id),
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
	 * off and retries); ops stay queued. Returns how many were confirmed and rejected.
	 */
	async flush(
		send: Transport,
	): Promise<{ sent: number; rejected: number; left: number }> {
		let sent = 0;
		let rejected = 0;
		for (;;) {
			const batch = (await this.locked(() => this.sorted())).slice(
				0,
				SYNC_BATCH_MAX,
			);
			if (batch.length === 0) return { sent, rejected, left: 0 };
			const res = await send(
				batch.map(({ opId, kind, row }) => ({ opId, kind, row }) as SyncOp),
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
			if (!progressed) return { sent, rejected, left };
		}
	}

	dead(): Promise<DeadOp[]> {
		return this.locked(() => this.store.listDead());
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
}
