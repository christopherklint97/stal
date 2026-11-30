// FIT files: parse running activities (Garmin Connect "Export Original", files copied off the
// watch, Garmin API downloads) and encode structured workouts for the watch. Uses Garmin's own
// FIT SDK (@garmin/fitsdk, an npm dependency under the FIT Protocol License; not vendored).
import { inflateRawSync } from "node:zlib";
import {
	Decoder,
	Encoder,
	type Mesg as FitMesg,
	Profile,
	Stream,
} from "@garmin/fitsdk";
import type { RunLap, RunSeries } from "#/db/schema/index.ts";
import type { Step } from "#/engine/run/plan.ts";

export type ParsedRun = {
	startedAt: number;
	/** Local minus UTC, minutes, from the activity message (null if the file has none). */
	utcOffsetMin: number | null;
	sport: string;
	subSport: string | null;
	distanceM: number | null;
	durationS: number;
	movingS: number | null;
	avgHr: number | null;
	maxHr: number | null;
	avgCadence: number | null;
	elevationGainM: number | null;
	laps: RunLap[];
	series: RunSeries;
};

export type ParseResult =
	| { ok: true; run: ParsedRun }
	| {
			ok: false;
			error: "not_fit" | "corrupt" | "no_session" | "not_running";
			detail?: string;
	  };

/** Sports accepted as runs (Garmin FIT sport enum names). */
const RUNNING = new Set(["running"]);
const MAX_POINTS = 600;
/** FIT timestamps count seconds from 1989-12-31T00:00:00Z. */
const FIT_EPOCH_S = 631_065_600;

type Mesg = Record<string, unknown>;
/** The SDK types messages loosely; field names follow its profile (camelCase). */
const put = (enc: Encoder, num: number, m: Mesg) =>
	enc.onMesg(num, m as FitMesg);
const num = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) ? v : null;
const time = (v: unknown): number | null =>
	v instanceof Date ? v.getTime() : typeof v === "number" ? v : null;
const round = (v: number | null, digits = 0) =>
	v == null ? null : Math.round(v * 10 ** digits) / 10 ** digits;

/** Running cadence in FIT is strides per minute (one foot); the app shows steps per minute. */
function spm(
	m: Mesg,
	field: "avgRunningCadence" | "avgCadence" | "cadence",
): number | null {
	const c =
		num(m[field]) ?? (field === "avgRunningCadence" ? num(m.avgCadence) : null);
	if (c == null) return null;
	const frac =
		num(
			m[field === "cadence" ? "fractionalCadence" : "avgFractionalCadence"],
		) ?? 0;
	return Math.round((c + frac) * 2);
}

export function parseFit(bytes: Uint8Array): ParseResult {
	let stream: Stream;
	try {
		stream = Stream.fromByteArray(Array.from(bytes));
		if (!Decoder.isFIT(stream)) return { ok: false, error: "not_fit" };
	} catch {
		return { ok: false, error: "not_fit" };
	}
	const dec = new Decoder(stream);
	if (!dec.checkIntegrity()) return { ok: false, error: "corrupt" };
	const { messages, errors } = dec.read({
		convertDateTimesToDates: true,
		convertTypesToStrings: true,
		applyScaleAndOffset: true,
		expandSubFields: true,
		expandComponents: true,
		mergeHeartRates: true,
	});
	if (errors.length)
		return { ok: false, error: "corrupt", detail: String(errors[0]) };
	const m = messages as unknown as Record<string, Mesg[] | undefined>;
	const session = m.sessionMesgs?.[0];
	if (!session) return { ok: false, error: "no_session" };
	const sport = String(session.sport ?? "generic");
	if (!RUNNING.has(sport))
		return { ok: false, error: "not_running", detail: sport };
	const startedAt = time(session.startTime) ?? time(session.timestamp);
	if (startedAt == null) return { ok: false, error: "no_session" };
	const activity = m.activityMesgs?.[0];
	const utc = time(activity?.timestamp);
	// local_date_time stays in FIT seconds (since 1989-12-31) after decoding.
	const lt = activity?.localTimestamp;
	const local = typeof lt === "number" ? (lt + FIT_EPOCH_S) * 1000 : time(lt);
	const utcOffsetMin =
		utc != null && local != null ? Math.round((local - utc) / 60_000) : null;

	const laps: RunLap[] = (m.lapMesgs ?? []).map((l) => ({
		startMs: time(l.startTime) ?? startedAt,
		seconds:
			round(num(l.totalTimerTime) ?? num(l.totalElapsedTime) ?? 0, 1) ?? 0,
		meters: round(num(l.totalDistance), 1),
		avgHr: num(l.avgHeartRate),
		maxHr: num(l.maxHeartRate),
		avgCadence: spm(l, "avgRunningCadence"),
	}));

	const records = (m.recordMesgs ?? []).filter(
		(r) => time(r.timestamp) != null,
	);
	const step = Math.max(1, Math.ceil(records.length / MAX_POINTS));
	const series: RunSeries = {
		t: [],
		hr: [],
		cadence: [],
		speed: [],
		altitude: [],
	};
	for (let i = 0; i < records.length; i += step) {
		const r = records[i];
		series.t.push(
			Math.round(((time(r.timestamp) as number) - startedAt) / 1000),
		);
		series.hr.push(num(r.heartRate));
		series.cadence.push(spm(r, "cadence"));
		series.speed.push(round(num(r.enhancedSpeed) ?? num(r.speed), 3));
		series.altitude.push(round(num(r.enhancedAltitude) ?? num(r.altitude), 1));
	}

	return {
		ok: true,
		run: {
			startedAt,
			utcOffsetMin,
			sport,
			subSport: session.subSport == null ? null : String(session.subSport),
			distanceM: round(num(session.totalDistance), 1),
			durationS:
				round(
					num(session.totalElapsedTime) ?? num(session.totalTimerTime) ?? 0,
					1,
				) ?? 0,
			movingS: round(num(session.totalTimerTime), 1),
			avgHr: num(session.avgHeartRate),
			maxHr: num(session.maxHeartRate),
			avgCadence: spm(session, "avgRunningCadence"),
			elevationGainM: num(session.totalAscent),
			laps,
			series,
		},
	};
}

// --- workouts for the watch --------------------------------------------------------------

export type WorkoutTarget =
	| { kind: "open" }
	/** Heart-rate zone in bpm (encoded as custom bpm + 100, FIT workout_hr). */
	| { kind: "hr"; low: number; high: number };

const INTENSITY: Record<Exclude<Step["kind"], "repeat">, string> = {
	warmup: "warmup",
	run: "active",
	walk: "rest",
	hard: "active",
	recover: "recovery",
	stride: "active",
	cooldown: "cooldown",
};

const STEP_NAME: Record<Exclude<Step["kind"], "repeat">, string> = {
	warmup: "Warm-up walk",
	run: "Easy run",
	walk: "Walk",
	hard: "Hard",
	recover: "Easy jog",
	stride: "Stride",
	cooldown: "Cool-down walk",
};

/** Workout name max length on most watches (FIT string, keep it short). */
const NAME_MAX = 15;

/**
 * A structured FIT workout (file type "workout"): warm-up, run/walk intervals, cool-down, with
 * an easy heart-rate target on easy running steps when one is known. Copy to GARMIN/NewFiles
 * over USB; the watch moves it to its workouts.
 */
export function encodeWorkout(input: {
	name: string;
	steps: readonly Step[];
	easyTarget: WorkoutTarget;
	createdAt?: Date;
}): Uint8Array {
	type Out = Record<string, unknown>;
	const out: Out[] = [];
	const push = (s: Exclude<Step, { kind: "repeat" }>) => {
		const easy = s.kind === "run" || s.kind === "recover";
		const t = easy ? input.easyTarget : { kind: "open" as const };
		out.push({
			messageIndex: out.length,
			wktStepName: STEP_NAME[s.kind],
			durationType: "time",
			durationValue: Math.round(s.seconds * 1000),
			intensity: INTENSITY[s.kind],
			...(t.kind === "hr"
				? {
						targetType: "heartRate",
						targetValue: 0,
						customTargetValueLow: Math.round(t.low) + 100,
						customTargetValueHigh: Math.round(t.high) + 100,
					}
				: { targetType: "open" }),
		});
	};
	for (const s of input.steps) {
		if (s.kind !== "repeat") {
			push(s);
			continue;
		}
		const first = out.length;
		for (const inner of s.steps) if (inner.kind !== "repeat") push(inner);
		out.push({
			messageIndex: out.length,
			durationType: "repeatUntilStepsCmplt",
			durationValue: first,
			targetType: "open",
			targetValue: s.times,
		});
	}
	const enc = new Encoder();
	put(enc, Profile.MesgNum.FILE_ID, {
		type: "workout",
		manufacturer: "development",
		product: 0,
		timeCreated: input.createdAt ?? new Date(),
		serialNumber: 1,
	});
	put(enc, Profile.MesgNum.WORKOUT, {
		sport: "running",
		subSport: "generic",
		wktName: input.name.slice(0, NAME_MAX),
		numValidSteps: out.length,
	});
	for (const s of out) put(enc, Profile.MesgNum.WORKOUT_STEP, s);
	return enc.close();
}

/** Decode a workout file back into its steps (tests, and a sanity check before download). */
export function decodeWorkout(bytes: Uint8Array) {
	const dec = new Decoder(Stream.fromByteArray(Array.from(bytes)));
	if (!dec.checkIntegrity()) throw new Error("bad workout file");
	const { messages } = dec.read({ convertTypesToStrings: true });
	const m = messages as unknown as Record<string, Mesg[] | undefined>;
	return {
		fileType: m.fileIdMesgs?.[0]?.type,
		workout: m.workoutMesgs?.[0],
		steps: m.workoutStepMesgs ?? [],
	};
}

// --- synthetic activity (fixtures; no personal data) ---------------------------------------

/**
 * A made-up running activity: steady easy running with laps per km. Used by the tests and the
 * screenshot seed, never shipped as anyone's data.
 */
export function encodeActivity(input: {
	start: Date;
	minutes: number;
	/** Metres per second. */
	speed: number;
	hr?: number;
	/** Steps per minute. */
	cadence?: number;
	sport?: string;
	utcOffsetMin?: number;
}): Uint8Array {
	const enc = new Encoder();
	const t0 = input.start.getTime();
	const at = (s: number) => new Date(t0 + s * 1000);
	const seconds = Math.round(input.minutes * 60);
	const hr = input.hr ?? 140;
	const cadence = input.cadence ?? 164;
	put(enc, Profile.MesgNum.FILE_ID, {
		type: "activity",
		manufacturer: "development",
		product: 0,
		timeCreated: input.start,
		serialNumber: 1,
	});
	const lapEvery = Math.round(1000 / input.speed);
	let lapStart = 0;
	const laps: Mesg[] = [];
	for (let s = 0; s <= seconds; s += 5) {
		const wave = Math.sin(s / 90);
		put(enc, Profile.MesgNum.RECORD, {
			timestamp: at(s),
			distance: input.speed * s,
			enhancedSpeed: input.speed * (1 + 0.04 * wave),
			heartRate: Math.round(hr - 12 * Math.exp(-s / 240) + 4 * wave),
			cadence: Math.round(cadence / 2 + wave),
			enhancedAltitude: 20 + 6 * Math.sin(s / 400),
		});
		if (s - lapStart >= lapEvery || s + 5 > seconds) {
			const len = s - lapStart;
			if (len > 0)
				laps.push({
					timestamp: at(s),
					startTime: at(lapStart),
					totalElapsedTime: len,
					totalTimerTime: len,
					totalDistance: input.speed * len,
					avgHeartRate: hr,
					maxHeartRate: hr + 8,
					avgCadence: Math.round(cadence / 2),
					sport: input.sport ?? "running",
				});
			lapStart = s;
		}
	}
	for (const l of laps) put(enc, Profile.MesgNum.LAP, l);
	put(enc, Profile.MesgNum.SESSION, {
		timestamp: at(seconds),
		startTime: input.start,
		totalElapsedTime: seconds,
		totalTimerTime: seconds,
		totalDistance: input.speed * seconds,
		avgHeartRate: hr,
		maxHeartRate: hr + 12,
		avgCadence: Math.round(cadence / 2),
		totalAscent: 18,
		sport: input.sport ?? "running",
		subSport: "generic",
		numLaps: laps.length,
		firstLapIndex: 0,
	});
	put(enc, Profile.MesgNum.ACTIVITY, {
		timestamp: at(seconds),
		localTimestamp: Math.round(
			t0 / 1000 + seconds + (input.utcOffsetMin ?? 60) * 60 - FIT_EPOCH_S,
		),
		numSessions: 1,
		type: "manual",
	});
	return enc.close();
}

// --- ZIP (Garmin exports and API downloads come zipped) ------------------------------------

/** Entries of a ZIP archive (stored or deflated), read from the central directory. */
export function unzip(
	bytes: Uint8Array,
	maxTotal = 50 * 1024 * 1024,
): { name: string; data: Uint8Array }[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let eocd = -1;
	for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--)
		if (view.getUint32(i, true) === 0x06054b50) {
			eocd = i;
			break;
		}
	if (eocd < 0) throw new Error("not a zip file");
	const count = view.getUint16(eocd + 10, true);
	let p = view.getUint32(eocd + 16, true);
	const out: { name: string; data: Uint8Array }[] = [];
	let total = 0;
	for (let i = 0; i < count; i++) {
		if (view.getUint32(p, true) !== 0x02014b50)
			throw new Error("bad zip directory");
		const method = view.getUint16(p + 10, true);
		const compressed = view.getUint32(p + 20, true);
		const size = view.getUint32(p + 24, true);
		const nameLen = view.getUint16(p + 28, true);
		const extraLen = view.getUint16(p + 30, true);
		const commentLen = view.getUint16(p + 32, true);
		const local = view.getUint32(p + 42, true);
		const name = new TextDecoder().decode(
			bytes.subarray(p + 46, p + 46 + nameLen),
		);
		p += 46 + nameLen + extraLen + commentLen;
		if (name.endsWith("/")) continue;
		total += size;
		if (total > maxTotal) throw new Error("zip too large");
		const lNameLen = view.getUint16(local + 26, true);
		const lExtraLen = view.getUint16(local + 28, true);
		const start = local + 30 + lNameLen + lExtraLen;
		const raw = bytes.subarray(start, start + compressed);
		if (method === 0) out.push({ name, data: raw.slice() });
		else if (method === 8)
			out.push({
				name,
				data: new Uint8Array(
					inflateRawSync(raw, { maxOutputLength: size || 1 }),
				),
			});
		else throw new Error(`unsupported zip method ${method}`);
	}
	return out;
}

export const isZip = (b: Uint8Array) =>
	b.length >= 4 &&
	b[0] === 0x50 &&
	b[1] === 0x4b &&
	b[2] === 0x03 &&
	b[3] === 0x04;
