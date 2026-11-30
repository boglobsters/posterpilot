import { describe, expect, it } from 'vitest';
import { lastActivity, measureLag, noteActivity } from './event-loop-lag';

describe('measureLag', () => {
	it('ignores ticks that arrive on time or only slightly late', () => {
		expect(measureLag(0, 500, 500, 250, null)).toBeNull();
		expect(measureLag(0, 740, 500, 250, null)).toBeNull();
	});

	it('reports how long the thread was blocked beyond the interval', () => {
		expect(measureLag(1000, 5500, 500, 250, null)).toEqual({
			blockedMs: 4000,
			activity: null,
			activityAgeMs: null
		});
	});

	it('names the activity noted before the block and how long ago', () => {
		expect(
			measureLag(1000, 4000, 500, 250, { label: 'discover#7 Better Call Saul', at: 900 })
		).toEqual({
			blockedMs: 2500,
			activity: 'discover#7 Better Call Saul',
			activityAgeMs: 3100
		});
	});
});

describe('noteActivity', () => {
	it('keeps the latest label and clears on null', () => {
		noteActivity('sync#1 Alien', 10);
		expect(lastActivity()).toEqual({ label: 'sync#1 Alien', at: 10 });
		noteActivity(null);
		expect(lastActivity()).toBeNull();
	});
});
