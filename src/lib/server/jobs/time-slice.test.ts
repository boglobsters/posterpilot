import { describe, expect, it } from 'vitest';
import { createTimeSlicer } from './time-slice';

describe('createTimeSlicer', () => {
	it('pauses only once the slice has run out, then starts a new slice', async () => {
		let clock = 0;
		let pauses = 0;
		const slice = createTimeSlicer({
			sliceMs: 50,
			now: () => clock,
			pause: async () => {
				pauses++;
			}
		});

		clock = 49;
		await slice();
		expect(pauses).toBe(0);

		clock = 50;
		await slice();
		expect(pauses).toBe(1);

		clock = 99;
		await slice();
		expect(pauses).toBe(1);

		clock = 100;
		await slice();
		expect(pauses).toBe(2);
	});

	it('lets a timer run during a busy stretch of awaited work', async () => {
		const slice = createTimeSlicer({ sliceMs: 0 });
		let timerRan = false;
		setTimeout(() => {
			timerRan = true;
		}, 0);
		// Awaiting settled promises alone never reaches the timer phase.
		for (let i = 0; i < 1000; i++) await Promise.resolve();
		expect(timerRan).toBe(false);
		await slice();
		expect(timerRan).toBe(true);
	});
});
