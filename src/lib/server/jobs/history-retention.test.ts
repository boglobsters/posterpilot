import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import * as schema from '$lib/server/db/schema';
import {
	jobItemOutcomes,
	jobs,
	mediaItems,
	resolutionAudits,
	serverInstances
} from '$lib/server/db/schema';
import { pruneHistory } from './history-retention';

let directory: string;
let client: Client;
let database: LibSQLDatabase<typeof schema>;
const now = new Date('2026-12-01T12:00:00.000Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

beforeAll(async () => {
	directory = await mkdtemp(join(tmpdir(), 'posterpilot-retention-'));
	client = createClient({ url: `file:${join(directory, 'retention.db')}` });
	database = drizzle(client, { schema });
	await migrate(database, { migrationsFolder: './drizzle' });
});

afterAll(async () => {
	client.close();
	await rm(directory, { recursive: true, force: true });
});

let itemA: number;
let itemB: number;

async function job(finishedDaysAgo: number | null, status: 'completed' | 'running' = 'completed') {
	const [row] = await database
		.insert(jobs)
		.values({
			type: 'sync',
			status,
			serverInstanceId: 'server-a',
			finishedAt: finishedDaysAgo === null ? null : daysAgo(finishedDaysAgo)
		})
		.returning();
	return row.id;
}

async function outcome(jobId: number, mediaItemId: number, status: 'success' | 'failed') {
	const [row] = await database
		.insert(jobItemOutcomes)
		.values({ jobId, serverInstanceId: 'server-a', mediaItemId, status })
		.returning();
	return row.id;
}

async function audit(
	mediaItemId: number,
	createdDaysAgo: number,
	overrides: Partial<typeof resolutionAudits.$inferInsert> = {}
) {
	const [row] = await database
		.insert(resolutionAudits)
		.values({
			serverInstanceId: 'server-a',
			mediaItemId,
			action: 'refreshed',
			previousTmdbId: '1',
			previousMediaType: 'movie',
			resultingTmdbId: '1',
			resultingMediaType: 'movie',
			reason: 'direct_tmdb_guid',
			createdAt: daysAgo(createdDaysAgo),
			...overrides
		})
		.returning();
	return row.id;
}

const remaining = async (table: typeof jobItemOutcomes | typeof resolutionAudits) =>
	(await database.select({ id: table.id }).from(table)).map((row) => row.id).sort((a, b) => a - b);

beforeEach(async () => {
	await database.delete(resolutionAudits);
	await database.delete(jobItemOutcomes);
	await database.delete(jobs);
	await database.delete(mediaItems);
	await database.delete(serverInstances);
	await database.insert(serverInstances).values({
		id: 'server-a',
		name: 'Server A',
		normalizedName: 'server a',
		type: 'jellyfin',
		enabled: true
	});
	[itemA, itemB] = (
		await database
			.insert(mediaItems)
			.values([
				{
					serverInstanceId: 'server-a',
					ratingKey: 'a',
					sectionKey: 'm',
					type: 'movie',
					title: 'A'
				},
				{ serverInstanceId: 'server-a', ratingKey: 'b', sectionKey: 'm', type: 'movie', title: 'B' }
			])
			.returning()
	).map((row) => row.id);
});

describe('pruneHistory', () => {
	it("drops old outcomes but keeps each title's latest job and unfinished work", async () => {
		const oldJob = await job(10);
		const recentJob = await job(1);
		const runningJob = await job(null, 'running');
		const oldSuccess = await outcome(oldJob, itemA, 'success');
		const oldFailedA = await outcome(oldJob, itemA, 'failed');
		// Item B's only outcome is old, so it is B's latest and must stay (review state).
		const oldOnlyB = await outcome(oldJob, itemB, 'failed');
		const recentA = await outcome(recentJob, itemA, 'success');
		const runningA = await outcome(runningJob, itemA, 'success');

		const result = await pruneHistory(client, { now, batchSize: 1, pause: async () => {} });

		// The old failure is kept (30 days for failures); the old success goes after 2.
		expect(await remaining(jobItemOutcomes)).toEqual(
			[oldFailedA, oldOnlyB, recentA, runningA].sort((a, b) => a - b)
		);
		expect(result.outcomes).toBe(1);
		expect(oldSuccess).toBeDefined();

		// 25 days on: the failure passes 30 days, and the then-old success is no longer
		// A's latest (the running job is newer); the running job's outcome stays.
		const later = await pruneHistory(client, { now: new Date(now.getTime() + 25 * 86_400_000) });
		expect(later.outcomes).toBe(2);
		expect(await remaining(jobItemOutcomes)).toEqual([oldOnlyB, runningA].sort((a, b) => a - b));
	});

	it('drops old no-op match refreshes but keeps changes, pins and the latest audit', async () => {
		const noop = await audit(itemA, 5);
		const changed = await audit(itemA, 5, { previousTmdbId: '1', resultingTmdbId: '2' });
		const pinned = await audit(itemA, 5, { action: 'pinned', userConfirmed: true });
		const recentNoop = await audit(itemA, 1);
		const latestB = await audit(itemB, 9);

		const result = await pruneHistory(client, { now });

		expect(result.audits).toBe(1);
		expect(await remaining(resolutionAudits)).toEqual(
			[changed, pinned, recentNoop, latestB].sort((a, b) => a - b)
		);
		expect(noop).toBeDefined();
	});
});
