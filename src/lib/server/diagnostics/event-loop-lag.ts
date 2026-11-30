/**
 * Event-loop lag monitor. PosterPilot serves pages and runs jobs on one thread, and
 * libsql runs every statement synchronously on it, so a long query or loop stalls every
 * page request. A timer that should fire every `intervalMs` notices when it fired late;
 * the delay is how long the thread was blocked. Jobs note what they are working on, so
 * each report names the job and title that held the thread.
 */

export interface LagReport {
	/** How long the thread was blocked, in ms (timer delay beyond its interval). */
	blockedMs: number;
	/** The last activity noted before the block, or null when idle. */
	activity: string | null;
	/** How long ago that activity was noted, in ms. */
	activityAgeMs: number | null;
}

let currentActivity: { label: string; at: number } | null = null;

/** Record what the job runner is doing now; null when it finishes. */
export function noteActivity(label: string | null, at = performance.now()): void {
	currentActivity = label === null ? null : { label: label.slice(0, 200), at };
}

export function lastActivity(): { label: string; at: number } | null {
	return currentActivity;
}

/**
 * Pure core: given when the previous tick ran and when this one ran, return a report
 * when the thread was blocked for at least `thresholdMs`, else null.
 */
export function measureLag(
	previousTick: number,
	thisTick: number,
	intervalMs: number,
	thresholdMs: number,
	activity: { label: string; at: number } | null
): LagReport | null {
	const blockedMs = Math.round(thisTick - previousTick - intervalMs);
	if (blockedMs < thresholdMs) return null;
	return {
		blockedMs,
		activity: activity?.label ?? null,
		activityAgeMs: activity ? Math.round(thisTick - activity.at) : null
	};
}

export function startLagMonitor(
	options: {
		intervalMs?: number;
		thresholdMs?: number;
		report?: (report: LagReport) => void;
	} = {}
): () => void {
	const intervalMs = options.intervalMs ?? 500;
	const thresholdMs = options.thresholdMs ?? 250;
	const report =
		options.report ??
		((lag: LagReport) =>
			console.warn(
				`[lag] ${new Date().toISOString()} event loop blocked ${lag.blockedMs} ms` +
					(lag.activity
						? ` during "${lag.activity}" (noted ${lag.activityAgeMs} ms earlier)`
						: ' (no job activity)')
			));
	let previous = performance.now();
	const timer = setInterval(() => {
		const tick = performance.now();
		const lag = measureLag(previous, tick, intervalMs, thresholdMs, currentActivity);
		previous = tick;
		if (lag) report(lag);
	}, intervalMs);
	(timer as unknown as { unref?: () => void }).unref?.();
	return () => clearInterval(timer);
}
