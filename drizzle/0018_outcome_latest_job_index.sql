DROP INDEX `job_item_outcomes_server_item_idx`;--> statement-breakpoint
CREATE INDEX `job_item_outcomes_server_item_job_idx` ON `job_item_outcomes` (`server_instance_id`,`media_item_id`,`job_id`);