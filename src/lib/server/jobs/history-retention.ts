/**
 * Fork-only (boglobsters/posterpilot): keeps job and match history from growing without
 * bound. Every library sync records one job outcome and (when it re-resolves a title) one
 * "refreshed" match audit per title, so an hourly sync of a 3,400-title library added
 * about 160 MB a day and slowed every query that reads that history.
 *
 * What is removed, in small batches so pages keep responding:
 * - successful job outcomes once their job finished `successDays` ago;
 * - any other job outcome once its job finished `otherDays` ago;
 * - "refreshed" match audits that changed nothing, once `successDays` old.
 * What is always kept: each title's outcomes from its latest job (the library's review
 * state reads exactly those), each title's latest match audit, every audit that changed
 * or pinned a match, and everything from jobs that have not finished.
 */
import type { Client } from '@libsql/client';

export interface HistoryRetentionOptions {
	now?: Date;
	successDays?: number;
	otherDays?: number;
	batchSize?: number;
	/** Called between batches; resolves when other work may run. */
	pause?: () => Promise<void>;
}

export interface HistoryRetentionResult {
	outcomes: number;
	audits: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TERMINAL = `'completed','partial_failed','failed','cancelled','interrupted'`;

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function seconds(date: Date): number {
	return Math.floor(date.getTime() / 1000);
}

async function deleteInBatches(
	client: Pick<Client, 'execute'>,
	selectIds: string,
	args: (string | number)[],
	table: string,
	batchSize: number,
	pause: () => Promise<void>
): Promise<number> {
	let total = 0;
	for (;;) {
		const result = await client.execute({
			sql: `delete from ${table} where id in (${selectIds} limit ?)`,
			args: [...args, batchSize]
		});
		total += result.rowsAffected;
		if (result.rowsAffected < batchSize) return total;
		await pause();
	}
}

export async function pruneHistory(
	client: Pick<Client, 'execute'>,
	options: HistoryRetentionOptions = {}
): Promise<HistoryRetentionResult> {
	const now = options.now ?? new Date();
	const successCutoff = seconds(new Date(now.getTime() - (options.successDays ?? 2) * DAY_MS));
	const otherCutoff = seconds(new Date(now.getTime() - (options.otherDays ?? 30) * DAY_MS));
	const batchSize = options.batchSize ?? 2000;
	const pause = options.pause ?? yieldToEventLoop;

	const outcomes = await deleteInBatches(
		client,
		`select o.id from job_item_outcomes o
			join jobs j on j.id = o.job_id
			where j.status in (${TERMINAL})
				and j.finished_at is not null
				and j.finished_at < case when o.status = 'success' then ? else ? end
				and (
					o.media_item_id is null
					or o.job_id < (
						select max(latest.job_id) from job_item_outcomes latest
						where latest.server_instance_id = o.server_instance_id
							and latest.media_item_id = o.media_item_id
					)
				)`,
		[successCutoff, otherCutoff],
		'job_item_outcomes',
		batchSize,
		pause
	);

	const audits = await deleteInBatches(
		client,
		`select a.id from resolution_audits a
			where a.action = 'refreshed'
				and a.user_confirmed = 0
				and a.created_at < ?
				and a.previous_tmdb_id is a.resulting_tmdb_id
				and a.previous_media_type is a.resulting_media_type
				and a.created_at < (
					select max(latest.created_at) from resolution_audits latest
					where latest.server_instance_id = a.server_instance_id
						and latest.media_item_id = a.media_item_id
				)`,
		[successCutoff],
		'resolution_audits',
		batchSize,
		pause
	);

	return { outcomes, audits };
}
