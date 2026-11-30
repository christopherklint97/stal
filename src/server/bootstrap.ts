// Everything the phone needs to train offline, cached in IndexedDB (src/lib/store.ts).
import type { Bootstrap } from "#/lib/api-types.ts";
import { engineState, liftStates } from "./engine.ts";
import { env } from "./env.ts";
import { listExercises } from "./exercises.ts";
import { activeSession, performanceSummary } from "./history.ts";
import { activeConfig, activeProgramme } from "./programme.ts";
import { loadRoutines } from "./routines.ts";
import { getSettings } from "./settings.ts";

export function bootstrap(): Bootstrap {
	const active = activeSession();
	const now = Date.now();
	const states = liftStates(active?.session.id);
	const programme = activeProgramme(now);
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
		programme,
		...performanceSummary(active?.session.id),
		liftStates: states,
		engine: engineState({ now, states, programme, config: activeConfig() }),
		activeSession: active,
	};
}
