/**
 * libsql runs every statement synchronously, so a job awaiting statement after
 * statement never hands the thread back: an awaited result settles as a microtask,
 * and page requests wait behind the whole run of them. A time slicer gives the event
 * loop one macrotask turn once a job has held the thread for `sliceMs`, so pages are
 * served between items instead of after a long stretch of them.
 */
export function createTimeSlicer(
	options: {
		sliceMs?: number;
		now?: () => number;
		pause?: () => Promise<void>;
	} = {}
): () => Promise<void> {
	const sliceMs = options.sliceMs ?? 50;
	const now = options.now ?? (() => performance.now());
	const pause =
		options.pause ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
	let sliceStartedAt = now();
	return async () => {
		if (now() - sliceStartedAt < sliceMs) return;
		await pause();
		sliceStartedAt = now();
	};
}
