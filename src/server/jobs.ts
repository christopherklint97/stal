// Minimal in-process scheduler. Jobs must be idempotent: state lives in the DB.
type Job = { name: string; everyMs: number; run: () => Promise<void> | void };

const jobs: Job[] = [];
let started = false;

export function registerJob(job: Job): void {
	if (jobs.some((j) => j.name === job.name)) return;
	jobs.push(job);
	if (started) schedule(job);
}

function schedule(job: Job) {
	let running = false;
	const tick = async () => {
		if (running) return;
		running = true;
		try {
			await job.run();
		} catch (err) {
			console.error(`[jobs] ${job.name} failed`, err);
		} finally {
			running = false;
		}
	};
	setTimeout(tick, 5_000);
	setInterval(tick, job.everyMs).unref?.();
}

export function startJobs(): void {
	if (started || process.env.DISABLE_JOBS === "1") return;
	started = true;
	for (const job of jobs) schedule(job);
	console.info(`[jobs] started ${jobs.length} jobs`);
}
