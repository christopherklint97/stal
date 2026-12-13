import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
	createDecipheriv,
	createECDH,
	createPublicKey,
	hkdfSync,
	randomBytes,
	randomUUID,
	verify,
} from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { eq } from "drizzle-orm";
import * as webpush from "web-push";
import { db } from "#/db/index.ts";
import { pushSubscriptions } from "#/db/schema/index.ts";
import { asUser, createTestUser } from "#/test/users.ts";
import { sendToUser } from "./push.ts";

// web-push talks to the push service through node:https; this stands in for the push service,
// records each request and answers with the status `statusFor(endpoint)` returns.
type Sent = { options: https.RequestOptions; body: Buffer };
let restore: (() => void) | undefined;
function fakePushService(statusFor: (endpoint: string) => number): Sent[] {
	const sent: Sent[] = [];
	const spy = spyOn(https, "request").mockImplementation(((
		options: https.RequestOptions,
		onResponse: (res: EventEmitter) => void,
	) => {
		const chunks: Buffer[] = [];
		return Object.assign(new EventEmitter(), {
			write(chunk: Uint8Array) {
				chunks.push(Buffer.from(chunk));
				return true;
			},
			end() {
				sent.push({ options, body: Buffer.concat(chunks) });
				const endpoint = `https://${options.hostname}${options.path}`;
				const res = Object.assign(new EventEmitter(), {
					statusCode: statusFor(endpoint),
					headers: {},
				});
				queueMicrotask(() => {
					onResponse(res);
					res.emit("end");
				});
			},
		});
	}) as unknown as typeof https.request);
	restore = () => spy.mockRestore();
	return sent;
}
afterEach(() => restore?.());

/** A browser's push subscription: its own P-256 key pair and auth secret, like PushManager makes. */
function browserSubscription(userId: string) {
	const ecdh = createECDH("prime256v1");
	ecdh.generateKeys();
	const auth = randomBytes(16);
	const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
	db.insert(pushSubscriptions)
		.values({
			userId,
			endpoint,
			p256dh: ecdh.getPublicKey().toString("base64url"),
			auth: auth.toString("base64url"),
		})
		.run();
	return { endpoint, ecdh, auth };
}

/** Decrypt an aes128gcm push body (RFC 8291) the way the browser does. */
function decrypt(
	body: Buffer,
	sub: { ecdh: ReturnType<typeof createECDH>; auth: Buffer },
): string {
	const salt = body.subarray(0, 16);
	const idLength = body.readUInt8(20);
	const serverKey = body.subarray(21, 21 + idLength);
	const record = body.subarray(21 + idLength);
	const info = Buffer.concat([
		Buffer.from("WebPush: info\0"),
		sub.ecdh.getPublicKey(),
		serverKey,
	]);
	const ikm = hkdfSync(
		"sha256",
		sub.ecdh.computeSecret(serverKey),
		sub.auth,
		info,
		32,
	);
	const derive = (label: string, length: number) =>
		Buffer.from(
			hkdfSync("sha256", Buffer.from(ikm), salt, Buffer.from(label), length),
		);
	const decipher = createDecipheriv(
		"aes-128-gcm",
		derive("Content-Encoding: aes128gcm\0", 16),
		derive("Content-Encoding: nonce\0", 12),
	);
	decipher.setAuthTag(record.subarray(-16));
	const padded = Buffer.concat([
		decipher.update(record.subarray(0, -16)),
		decipher.final(),
	]);
	// The last record ends with a 0x02 delimiter and optional zero padding.
	return padded.subarray(0, padded.lastIndexOf(2)).toString();
}

/** Check the `vapid t=<JWT>, k=<public key>` header: ES256 signature, audience, subject. */
function readVapid(authorization: string, publicKey: string) {
	const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(
		authorization,
	);
	if (!match) throw new Error(`not a VAPID header: ${authorization}`);
	const [, header = "", claims = "", signature = "", k] = match;
	const raw = Buffer.from(publicKey, "base64url");
	const key = createPublicKey({
		key: {
			kty: "EC",
			crv: "P-256",
			x: raw.subarray(1, 33).toString("base64url"),
			y: raw.subarray(33).toString("base64url"),
		},
		format: "jwk",
	});
	const decode = (part: string) =>
		JSON.parse(Buffer.from(part, "base64url").toString());
	return {
		k,
		signed: verify(
			"sha256",
			Buffer.from(`${header}.${claims}`),
			{ key, dsaEncoding: "ieee-p1363" },
			Buffer.from(signature, "base64url"),
		),
		header: decode(header),
		claims: decode(claims),
	};
}

const subject = "mailto:push-test@example.com";
let vapid: { publicKey: string; privateKey: string };
beforeAll(() => {
	vapid = webpush.generateVAPIDKeys();
	webpush.setVapidDetails(subject, vapid.publicKey, vapid.privateKey);
});

const rowsOf = (userId: string) =>
	db
		.select()
		.from(pushSubscriptions)
		.where(eq(pushSubscriptions.userId, userId))
		.all();

describe("web push send path", () => {
	test("sends an encrypted, VAPID-signed request and records the delivery", async () => {
		const user = createTestUser();
		const sub = browserSubscription(user.id);
		const other = createTestUser();
		browserSubscription(other.id);
		const sent = fakePushService(() => 201);

		const n = await asUser(user, () =>
			sendToUser(
				{
					title: "Rest over",
					body: "Next: squat",
					path: "/workout",
					tag: "rest",
				},
				120,
			),
		);

		// Only the current user's device, never another account's.
		expect(n).toBe(1);
		expect(sent).toHaveLength(1);
		const [{ options, body }] = sent as [Sent];
		const url = new URL(sub.endpoint);
		expect(options.method).toBe("POST");
		expect(options.hostname).toBe(url.hostname);
		expect(options.path).toBe(url.pathname);
		const headers = options.headers as Record<string, string | number>;
		expect(headers.TTL).toBe(120);
		expect(headers.Urgency).toBe("high");
		expect(headers["content-type"]).toBe("application/json");
		expect(headers["Content-Encoding"]).toBe("aes128gcm");
		expect(headers["Content-Length"]).toBe(body.length);

		const jwt = readVapid(String(headers.Authorization), vapid.publicKey);
		expect(jwt.k).toBe(vapid.publicKey);
		expect(jwt.signed).toBe(true);
		expect(jwt.header).toEqual({ typ: "JWT", alg: "ES256" });
		expect(jwt.claims.aud).toBe(url.origin);
		expect(jwt.claims.sub).toBe(subject);
		const now = Date.now() / 1000;
		expect(jwt.claims.exp).toBeGreaterThan(now);
		expect(jwt.claims.exp).toBeLessThanOrEqual(now + 24 * 3600);

		// The declarative web push JSON, readable once decrypted with the browser's keys.
		expect(JSON.parse(decrypt(body, sub))).toEqual({
			web_push: 8030,
			notification: {
				title: "Rest over",
				body: "Next: squat",
				navigate: new URL("/workout", process.env.PUBLIC_URL).href,
				tag: "rest",
				silent: false,
			},
		});
		expect(rowsOf(user.id)[0]?.lastOkAt).toBeNumber();
		expect(rowsOf(other.id)[0]?.lastOkAt).toBeNull();
	});

	test("prunes subscriptions the push service reports gone (404/410) and keeps the rest", async () => {
		const user = createTestUser();
		const gone = browserSubscription(user.id).endpoint;
		const notFound = browserSubscription(user.id).endpoint;
		const failing = browserSubscription(user.id).endpoint;
		const statuses: Record<string, number> = {
			[gone]: 410,
			[notFound]: 404,
			[failing]: 500,
		};
		const sent = fakePushService((endpoint) => statuses[endpoint] ?? 201);
		const logged = spyOn(console, "error").mockImplementation(() => {});

		let logs: unknown[][];
		try {
			expect(await asUser(user, () => sendToUser({ title: "Test" }))).toBe(0);
		} finally {
			logs = [...logged.mock.calls];
			logged.mockRestore();
		}

		expect(sent).toHaveLength(3);
		const left = rowsOf(user.id);
		expect(left.map((r) => r.endpoint)).toEqual([failing]);
		expect(left[0]?.lastOkAt).toBeNull();
		// Only the 500 is logged; the gone ones are pruned quietly.
		expect(logs.map((call) => call[1])).toEqual([500]);
	});
});
