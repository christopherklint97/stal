// Web push to a user's devices. A subscription (one browser on one device) belongs to the user
// who last subscribed with it, so a shared phone only gets the signed-in account's pushes.
import { eq } from "drizzle-orm";
import * as webpush from "web-push";
import { db } from "#/db/index.ts";
import { pushSubscriptions } from "#/db/schema/index.ts";
import { mine, mineAnd, owned, uid } from "./context.ts";
import { env } from "./env.ts";
import { HttpError } from "./http.ts";

const vapid =
	env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
		? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }
		: null;
export const pushEnabled = vapid !== null;
if (vapid)
	webpush.setVapidDetails(env.VAPID_SUBJECT, vapid.publicKey, vapid.privateKey);

export type PushMessage = {
	title: string;
	body?: string;
	path?: string;
	tag?: string;
};

/**
 * Declarative web push (Safari 18.4+ shows it without running the service worker, which is
 * what makes it dependable on iOS); other browsers hand the same JSON to src/sw.ts.
 */
export function pushPayload(msg: PushMessage) {
	return {
		web_push: 8030,
		notification: {
			title: msg.title,
			body: msg.body,
			navigate: new URL(msg.path ?? "/", env.PUBLIC_URL).href,
			tag: msg.tag,
			silent: false,
		},
	};
}

/**
 * Send to the current user's subscribed devices; gone subscriptions are pruned. Returns how
 * many took it.
 */
export async function pushToUser(
	msg: PushMessage,
	ttlSeconds = 300,
): Promise<number> {
	if (!pushEnabled) return 0;
	return sendToUser(msg, ttlSeconds);
}

/**
 * The send path behind `pushToUser`, minus the "is push configured" check: it uses whatever
 * VAPID details web-push holds (set above from env; tests set throwaway keys).
 */
export async function sendToUser(
	msg: PushMessage,
	ttlSeconds = 300,
): Promise<number> {
	const subs = db
		.select()
		.from(pushSubscriptions)
		.where(mine(pushSubscriptions))
		.all();
	const body = JSON.stringify(pushPayload(msg));
	let sent = 0;
	await Promise.all(
		subs.map(async (sub) => {
			try {
				await webpush.sendNotification(
					{
						endpoint: sub.endpoint,
						keys: { p256dh: sub.p256dh, auth: sub.auth },
					},
					body,
					{
						TTL: ttlSeconds,
						urgency: "high",
						headers: { "content-type": "application/json" },
					},
				);
				sent++;
				db.update(pushSubscriptions)
					.set({ lastOkAt: Date.now() })
					.where(owned(pushSubscriptions, sub.id))
					.run();
			} catch (err) {
				const status = (err as { statusCode?: number }).statusCode;
				if (status === 404 || status === 410)
					db.delete(pushSubscriptions)
						.where(owned(pushSubscriptions, sub.id))
						.run();
				else
					console.error("[push] send failed", status, (err as Error).message);
			}
		}),
	);
	return sent;
}

/** Push services of Chrome/Edge/Android (FCM), Firefox, Safari/iOS and Windows. */
export const PUSH_HOST_SUFFIXES = [
	"fcm.googleapis.com",
	"updates.push.services.mozilla.com",
	"push.services.mozilla.com",
	"web.push.apple.com",
	"push.apple.com",
	"notify.windows.com",
];

/** The endpoint is a URL the server will POST to: only browser push services. */
export function isAllowedPushEndpoint(endpoint: string): boolean {
	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		return false;
	}
	if (url.protocol !== "https:" || url.username || url.password) return false;
	if (url.port && url.port !== "443") return false;
	const host = url.hostname.toLowerCase();
	return PUSH_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

export function savePushSubscription(
	input: { endpoint: string; keys: { p256dh: string; auth: string } },
	userAgent: string | null,
): void {
	if (!isAllowedPushEndpoint(input.endpoint))
		throw new HttpError(400, "push endpoint not allowed");
	// The same endpoint under another account moves to this one (same phone, new sign-in).
	const row = {
		userId: uid(),
		p256dh: input.keys.p256dh,
		auth: input.keys.auth,
		userAgent: userAgent?.slice(0, 300) ?? null,
		lastOkAt: null,
	};
	db.insert(pushSubscriptions)
		.values({ endpoint: input.endpoint, ...row })
		.onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: row })
		.run();
}

/** Unsubscribe one of the current user's devices; other users' endpoints are left alone. */
export function deletePushSubscription(endpoint: string): void {
	db.delete(pushSubscriptions)
		.where(mineAnd(pushSubscriptions, eq(pushSubscriptions.endpoint, endpoint)))
		.run();
}
