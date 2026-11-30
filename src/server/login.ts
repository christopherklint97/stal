// The login page: plain server-rendered HTML (no script), so it works before the app's code is
// allowed to load and leaks nothing about anyone's data. GET shows the form, POST checks it.
import { type Locale, pickLocale } from "#/i18n/locale.ts";
import {
	checkCredentials,
	clientIp,
	createSession,
	isKnownLogin,
	type LoginLimiter,
	loginLimiter,
	rememberLogin,
	type Slots,
	safeRedirect,
	scryptSlots,
	sessionCookie,
	sleep,
} from "./auth.ts";

const TEXT = {
	en: {
		title: "Sign in",
		lead: "Strength training and running log",
		username: "Username",
		password: "Password",
		submit: "Sign in",
		failed: "Wrong username or password.",
		limited: "Too many attempts. Try again in {min} min.",
		busy: "The server is busy. Try again in a moment.",
		unavailable: "Signing in isn't possible right now. Try again later.",
		bad: "Something was missing. Try again.",
		help: "No account? Accounts are created by whoever runs this server.",
	},
	sv: {
		title: "Logga in",
		lead: "Träningslogg för styrka och löpning",
		username: "Användarnamn",
		password: "Lösenord",
		submit: "Logga in",
		failed: "Fel användarnamn eller lösenord.",
		limited: "För många försök. Försök igen om {min} min.",
		busy: "Servern är upptagen. Försök igen om en stund.",
		unavailable: "Det går inte att logga in just nu. Försök igen senare.",
		bad: "Något saknades. Försök igen.",
		help: "Inget konto? Konton skapas av den som driver servern.",
	},
} satisfies Record<Locale, Record<string, string>>;

const esc = (s: string) =>
	s.replace(
		/[&<>"']/g,
		(c) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				c
			] as string,
	);

function localeOf(request: Request, url: URL): Locale {
	const q = url.searchParams.get("lang");
	if (q === "sv" || q === "en") return q;
	return pickLocale(request.headers.get("accept-language"));
}

export function loginPage(o: {
	locale: Locale;
	next: string;
	username?: string;
	error?: string;
}): string {
	const t = TEXT[o.locale];
	const other: Locale = o.locale === "sv" ? "en" : "sv";
	const nextQ = o.next === "/" ? "" : `&next=${encodeURIComponent(o.next)}`;
	return `<!doctype html>
<html lang="${o.locale}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f8f6f2" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#121418" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<title>${t.title} · Stål</title>
<style>
:root{--bg:oklch(0.975 0.004 85);--fg:oklch(0.2 0.01 60);--card:#fff;--muted:oklch(0.45 0.012 60);--border:oklch(0.84 0.008 85);--primary:oklch(0.8 0.15 75);--pfg:oklch(0.2 0.03 60);--err:oklch(0.53 0.2 27);--errbg:oklch(0.95 0.03 27)}
@media (prefers-color-scheme:dark){:root{--bg:oklch(0.165 0.006 250);--fg:oklch(0.96 0.005 85);--card:oklch(0.21 0.008 250);--muted:oklch(0.74 0.01 250);--border:oklch(0.36 0.012 250);--err:oklch(0.72 0.17 25);--errbg:oklch(0.27 0.05 25)}}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 20px calc(24px + env(safe-area-inset-bottom));font:17px/1.45 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--fg)}
main{width:min(380px,100%)}
.brand{display:flex;align-items:center;gap:12px;margin:0 0 20px}
.brand img{width:44px;height:44px;border-radius:11px}
h1{margin:0;font-size:1.6rem;letter-spacing:-.01em}
.lead{margin:2px 0 0;color:var(--muted);font-size:.95rem}
form{display:grid;gap:14px;padding:20px;border:1px solid var(--border);border-radius:16px;background:var(--card)}
label{display:grid;gap:6px;font-size:.95rem;font-weight:500}
input{font:inherit;font-size:17px;min-height:48px;padding:10px 12px;border:1px solid var(--border);border-radius:10px;background:var(--bg);color:inherit}
input:focus{outline:3px solid color-mix(in oklch,var(--primary) 60%,transparent);outline-offset:1px}
button{font:inherit;font-weight:600;min-height:50px;margin-top:4px;border:0;border-radius:12px;background:var(--primary);color:var(--pfg);cursor:pointer}
.err{margin:0;padding:10px 12px;border-radius:10px;background:var(--errbg);color:var(--err);font-size:.95rem}
.foot{display:flex;justify-content:space-between;gap:12px;margin-top:14px;color:var(--muted);font-size:.85rem}
.foot a{color:inherit;white-space:nowrap}
</style></head><body><main>
<div class="brand"><img src="/apple-touch-icon.png" alt=""><div><h1>${t.title}</h1><p class="lead">${t.lead}</p></div></div>
<form method="post" action="/login?lang=${o.locale}${nextQ}">
${o.error ? `<p class="err" role="alert">${esc(o.error)}</p>` : ""}
<label>${t.username}<input name="username" value="${esc(o.username ?? "")}" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="64" required${o.username ? "" : " autofocus"}></label>
<label>${t.password}<input name="password" type="password" autocomplete="current-password" maxlength="200" required${o.username ? " autofocus" : ""}></label>
<button type="submit">${t.submit}</button>
</form>
<div class="foot"><span>${t.help}</span><a href="/login?lang=${other}${nextQ}" hreflang="${other}">${other === "sv" ? "Svenska" : "English"}</a></div>
</main></body></html>`;
}

function html(body: string, status = 200, extra: Record<string, string> = {}) {
	return new Response(body, {
		status,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			...extra,
		},
	});
}

const MAX_FORM = 4096;

/** GET/POST /login. The gate has already checked the Origin of the POST. */
export async function handleLogin(
	request: Request,
	limiter: LoginLimiter = loginLimiter,
	slots: Slots = scryptSlots,
): Promise<Response> {
	const url = new URL(request.url);
	const locale = localeOf(request, url);
	const next = safeRedirect(url.searchParams.get("next"));
	const t = TEXT[locale];
	if (request.method !== "POST")
		return html(loginPage({ locale, next }), 200, {
			"content-language": locale,
		});

	const raw = (await request.text()).slice(0, MAX_FORM + 1);
	if (raw.length > MAX_FORM)
		return html(loginPage({ locale, next, error: t.bad }), 413);
	const form = new URLSearchParams(raw);
	const username = (form.get("username") ?? "").trim().slice(0, 64);
	const password = form.get("password") ?? "";
	if (!username || !password)
		return html(loginPage({ locale, next, username, error: t.bad }), 400);

	const refuse = (error: string, status: number, retryAfterS: number) =>
		html(loginPage({ locale, next, username, error }), status, {
			"retry-after": String(retryAfterS),
		});

	// No client address: refuse rather than share one rate-limit bucket between everyone.
	const ip = clientIp(request);
	if (!ip) {
		console.error(
			JSON.stringify({ event: "login_refused", reason: "no_peer_address" }),
		);
		return refuse(t.unavailable, 503, 60);
	}
	const attempt = limiter.begin(ip, username, {
		knownIp: isKnownLogin(username, ip),
	});
	if (!attempt.ok)
		return refuse(
			t.limited.replace(
				"{min}",
				String(Math.max(1, Math.ceil(attempt.retryAfterS / 60))),
			),
			429,
			attempt.retryAfterS,
		);
	if (attempt.delayMs) await sleep(attempt.delayMs);
	const release = slots.take();
	if (!release) {
		limiter.cancel(ip, username, attempt.at);
		return refuse(t.busy, 429, 1);
	}
	let user: Awaited<ReturnType<typeof checkCredentials>>;
	try {
		user = await checkCredentials(username, password);
	} finally {
		release();
	}
	if (!user)
		return html(loginPage({ locale, next, username, error: t.failed }), 401);
	limiter.succeed(ip, username, attempt.at);
	rememberLogin(user.id, ip);
	const token = createSession(user.id, request.headers.get("user-agent"));
	return new Response(null, {
		status: 303,
		headers: {
			location: next,
			"set-cookie": sessionCookie(token),
			"cache-control": "no-store",
		},
	});
}
