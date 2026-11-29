// Service worker registration and web push subscription.
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useState,
} from "react";
import { toast } from "sonner";
import { useT } from "#/i18n/index.ts";
import { api } from "#/lib/api.ts";
import { useApp } from "#/lib/app-store.ts";

type PwaState = {
	online: boolean;
	push: {
		supported: boolean;
		permission: NotificationPermission | "unsupported";
		subscribed: boolean;
		enable: () => Promise<boolean>;
		disable: () => Promise<void>;
	};
};

const PwaContext = createContext<PwaState | null>(null);

export function usePwa(): PwaState {
	const ctx = useContext(PwaContext);
	if (!ctx) throw new Error("usePwa outside PwaProvider");
	return ctx;
}

function urlBase64ToUint8Array(base64: string) {
	const padding = "=".repeat((4 - (base64.length % 4)) % 4);
	const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
	return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

export function PwaProvider({ children }: { children: ReactNode }) {
	const t = useT();
	const vapidPublicKey = useApp((s) => s.boot?.push.publicKey ?? null);
	const [online, setOnline] = useState(true);
	const [registration, setRegistration] =
		useState<ServiceWorkerRegistration | null>(null);
	const [permission, setPermission] = useState<
		NotificationPermission | "unsupported"
	>("unsupported");
	const [subscribed, setSubscribed] = useState(false);
	const pushSupported =
		typeof window !== "undefined" &&
		"serviceWorker" in navigator &&
		"PushManager" in window &&
		"Notification" in window;

	useEffect(() => {
		setOnline(navigator.onLine);
		if ("Notification" in window) setPermission(Notification.permission);
		const on = () => setOnline(true);
		const off = () => setOnline(false);
		window.addEventListener("online", on);
		window.addEventListener("offline", off);
		return () => {
			window.removeEventListener("online", on);
			window.removeEventListener("offline", off);
		};
	}, []);

	// Production builds only. A new worker takes over by itself (src/sw.ts); offer a reload
	// when the worker under a long-open page changes.
	useEffect(() => {
		if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
		let cancelled = false;
		let registered: ServiceWorkerRegistration | undefined;
		const check = () => {
			if (document.visibilityState === "visible")
				registered?.update().catch(() => {});
		};
		const hadWorker = Boolean(navigator.serviceWorker.controller);
		const onWorkerChange = () => {
			if (!hadWorker || Date.now() - performance.timeOrigin < 120_000) return;
			toast(t.common.updateAvailable, {
				id: "pwa-update",
				duration: Number.POSITIVE_INFINITY,
				action: {
					label: t.common.reload,
					onClick: () => window.location.reload(),
				},
			});
		};
		navigator.serviceWorker.addEventListener(
			"controllerchange",
			onWorkerChange,
		);
		document.addEventListener("visibilitychange", check);
		import("virtual:pwa-register").then(({ registerSW }) => {
			registerSW({
				onRegisteredSW(_url, reg) {
					if (cancelled || !reg) return;
					registered = reg;
					setRegistration(reg);
					reg.pushManager
						?.getSubscription()
						.then((s) => setSubscribed(Boolean(s)));
				},
			});
		});
		return () => {
			cancelled = true;
			navigator.serviceWorker.removeEventListener(
				"controllerchange",
				onWorkerChange,
			);
			document.removeEventListener("visibilitychange", check);
		};
	}, [t]);

	const enable = useCallback(async () => {
		if (!pushSupported || !vapidPublicKey) return false;
		const result = await Notification.requestPermission();
		setPermission(result);
		if (result !== "granted") return false;
		const reg = registration ?? (await navigator.serviceWorker.ready);
		const sub =
			(await reg.pushManager.getSubscription()) ??
			(await reg.pushManager.subscribe({
				userVisibleOnly: true,
				applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
			}));
		const json = sub.toJSON() as {
			endpoint: string;
			keys: { p256dh: string; auth: string };
		};
		await api("/api/push/subscribe", {
			body: { endpoint: json.endpoint, keys: json.keys },
		});
		setSubscribed(true);
		return true;
	}, [pushSupported, vapidPublicKey, registration]);

	const disable = useCallback(async () => {
		const reg = registration ?? (await navigator.serviceWorker.ready);
		const sub = await reg.pushManager.getSubscription();
		if (sub) {
			await api("/api/push/unsubscribe", {
				body: { endpoint: sub.endpoint },
			}).catch(() => {});
			await sub.unsubscribe();
		}
		setSubscribed(false);
	}, [registration]);

	return (
		<PwaContext.Provider
			value={{
				online,
				push: {
					supported: pushSupported && Boolean(vapidPublicKey),
					permission,
					subscribed,
					enable,
					disable,
				},
			}}
		>
			{children}
		</PwaContext.Provider>
	);
}
