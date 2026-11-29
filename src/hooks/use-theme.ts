import { useCallback, useSyncExternalStore } from "react";

export type ThemePref = "light" | "dark" | "system";
const KEY = "stal-theme";
/** Dark first: used until the owner picks something else. */
const DEFAULT: ThemePref = "dark";

const listeners = new Set<() => void>();
function read(): ThemePref {
	if (typeof localStorage === "undefined") return DEFAULT;
	const v = localStorage.getItem(KEY);
	return v === "light" || v === "dark" || v === "system" ? v : DEFAULT;
}

export function applyTheme(pref: ThemePref) {
	const dark =
		pref === "dark" ||
		(pref === "system" &&
			window.matchMedia("(prefers-color-scheme: dark)").matches);
	document.documentElement.classList.toggle("dark", dark);
	document.documentElement.style.colorScheme = dark ? "dark" : "light";
	document
		.querySelector('meta[name="theme-color"]')
		?.setAttribute("content", dark ? "#121417" : "#f8f7f4");
}

/** Inline script run before paint to avoid a theme flash. */
export const themeBootScript = `(function(){try{var p=localStorage.getItem('${KEY}')||'${DEFAULT}';var d=p==='dark'||(p==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);document.documentElement.style.colorScheme=d?'dark':'light'}catch(e){document.documentElement.classList.add('dark')}})()`;

export function useTheme() {
	const theme = useSyncExternalStore(
		(cb) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		read,
		() => DEFAULT,
	);
	const setTheme = useCallback((pref: ThemePref) => {
		localStorage.setItem(KEY, pref);
		applyTheme(pref);
		for (const l of listeners) l();
	}, []);
	return { theme, setTheme } as const;
}
