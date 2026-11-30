// A minimal FIT file writer, written from the public FIT protocol description: a 14-byte file
// header, definition and data messages (little-endian, local message types 0–15) and the
// CRC-16 trailer. It writes only what the app needs: workouts for the watch and synthetic
// activities for tests. Decoding goes through an independent library (fit-file-parser).

/** FIT base types: [base type byte, size in bytes, invalid value]. */
export const BASE = {
	enum: [0x00, 1, 0xff],
	uint8: [0x02, 1, 0xff],
	uint16: [0x84, 2, 0xffff],
	uint32: [0x86, 4, 0xffffffff],
	uint32z: [0x8c, 4, 0],
	string: [0x07, 0, 0],
} as const;
export type BaseType = keyof typeof BASE;

/** [field number, base type, value (null = invalid), string size in bytes]. */
export type Field = [
	num: number,
	type: BaseType,
	value: number | string | null,
	size?: number,
];

/** FIT date_time: seconds since 1989-12-31T00:00:00Z. */
export const FIT_EPOCH_S = 631_065_600;
export const fitTime = (d: Date | number) =>
	Math.round((typeof d === "number" ? d : d.getTime()) / 1000) - FIT_EPOCH_S;

/** Global message numbers used here (FIT profile). */
export const MESG = {
	fileId: 0,
	session: 18,
	lap: 19,
	record: 20,
	workout: 26,
	workoutStep: 27,
	activity: 34,
} as const;

// CRC-16 as given in the FIT protocol description (nibble table, polynomial 0xA001).
const CRC_TABLE = [
	0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001,
	0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
];

export function fitCrc(bytes: Uint8Array, crc = 0): number {
	let c = crc;
	for (const b of bytes) {
		let tmp = CRC_TABLE[c & 0xf];
		c = (c >> 4) & 0x0fff;
		c = c ^ tmp ^ CRC_TABLE[b & 0xf];
		tmp = CRC_TABLE[c & 0xf];
		c = (c >> 4) & 0x0fff;
		c = c ^ tmp ^ CRC_TABLE[(b >> 4) & 0xf];
	}
	return c;
}

const PROTOCOL_VERSION = 0x20; // 2.0
const PROFILE_VERSION = 2132; // 21.32; only the fields above are written

function fieldSize(f: Field): number {
	const [, type, , size] = f;
	if (type === "string") return Math.max(1, Math.min(255, size ?? 16));
	return BASE[type][1];
}

/** Collects messages and returns a complete .fit file. */
export class FitWriter {
	private body: number[] = [];
	/** Layout signature → local message type. */
	private locals = new Map<string, number>();
	private next = 0;

	message(global: number, fields: readonly Field[]): this {
		const sig = `${global}:${fields.map((f) => `${f[0]}/${f[1]}/${fieldSize(f)}`).join(",")}`;
		let local = this.locals.get(sig);
		if (local === undefined) {
			local = this.next;
			this.next = (this.next + 1) % 16;
			// A reused slot needs a fresh definition for the layout that held it before.
			for (const [k, v] of this.locals) if (v === local) this.locals.delete(k);
			this.locals.set(sig, local);
			this.define(local, global, fields);
		}
		this.body.push(local & 0x0f);
		for (const f of fields) this.value(f);
		return this;
	}

	private define(local: number, global: number, fields: readonly Field[]) {
		if (fields.length > 255) throw new Error("too many fields");
		this.body.push(0x40 | (local & 0x0f), 0, 0); // header, reserved, little-endian
		this.u(global, 2);
		this.body.push(fields.length);
		for (const f of fields) this.body.push(f[0], fieldSize(f), BASE[f[1]][0]);
	}

	private value(f: Field) {
		const [, type, v] = f;
		const size = fieldSize(f);
		if (type === "string") {
			const text = new TextEncoder().encode(typeof v === "string" ? v : "");
			// Keep room for the terminating zero and don't split a UTF-8 sequence.
			let n = Math.min(text.length, size - 1);
			while (n > 0 && n < text.length && (text[n] & 0xc0) === 0x80) n--;
			for (let i = 0; i < size; i++) this.body.push(i < n ? text[i] : 0);
			return;
		}
		const invalid = BASE[type][2];
		const max = 2 ** (8 * size) - 1;
		const n =
			typeof v === "number" && Number.isFinite(v)
				? Math.min(Math.max(Math.round(v), 0), max)
				: invalid;
		this.u(n, size);
	}

	private u(n: number, size: number) {
		for (let i = 0; i < size; i++)
			this.body.push(Math.floor(n / 2 ** (8 * i)) & 0xff);
	}

	finish(): Uint8Array {
		const out = new Uint8Array(14 + this.body.length + 2);
		const view = new DataView(out.buffer);
		out[0] = 14;
		out[1] = PROTOCOL_VERSION;
		view.setUint16(2, PROFILE_VERSION, true);
		view.setUint32(4, this.body.length, true);
		out.set([0x2e, 0x46, 0x49, 0x54], 8); // ".FIT"
		view.setUint16(12, fitCrc(out.subarray(0, 12)), true);
		out.set(this.body, 14);
		view.setUint16(
			14 + this.body.length,
			fitCrc(out.subarray(0, 14 + this.body.length)),
			true,
		);
		return out;
	}
}
