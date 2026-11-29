// Everything the phone needs to train offline, cached in IndexedDB (src/lib/store.ts).
import type { Bootstrap } from "#/lib/api-types.ts";
import { env } from "./env.ts";
import { listExercises } from "./exercises.ts";
import { activeSession, performanceSummary } from "./history.ts";
import { activeProgramme } from "./programme.ts";
import { loadRoutines } from "./routines.ts";
import { getSettings } from "./settings.ts";

export function bootstrap(): Bootstrap {
	const active = activeSession();
	return {
		serverTime: Date.now(),
		push: {
			publicKey:
				env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
					? env.VAPID_PUBLIC_KEY
					: null,
		},
		settings: getSettings(),
		exercises: listExercises(),
		routines: loadRoutines({ programmeId: null }),
		programme: activeProgramme(),
		...performanceSummary(active?.session.id),
		activeSession: active,
	};
}
