// Timer sounds: rest over, a hold starting and its target reached. iOS only plays Web Audio after
// a tap has resumed the context, so ticking a set and starting a hold call unlockAudio().
let ctx: AudioContext | null = null;

export function unlockAudio() {
	if (typeof window === "undefined") return;
	const AC =
		window.AudioContext ??
		(window as unknown as { webkitAudioContext?: typeof AudioContext })
			.webkitAudioContext;
	if (!AC) return;
	ctx ??= new AC();
	// iOS also reports "interrupted" (after a call or a locked screen).
	if (ctx.state !== "running") void ctx.resume().catch(() => {});
}

/** Three notes for a timer that is done; pass others for a different signal. */
export function beep(notes: readonly number[] = [880, 880, 1320]) {
	navigator.vibrate?.([200, 100, 200]);
	if (ctx?.state !== "running") return;
	const t0 = ctx.currentTime;
	for (const [i, freq] of notes.entries()) {
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.frequency.value = freq;
		osc.type = "sine";
		const start = t0 + i * 0.22;
		gain.gain.setValueAtTime(0.0001, start);
		gain.gain.exponentialRampToValueAtTime(0.4, start + 0.02);
		gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
		osc.connect(gain).connect(ctx.destination);
		osc.start(start);
		osc.stop(start + 0.2);
	}
}
