CREATE INDEX `idx_folders_lower_path` ON `folders` (lower("path"));--> statement-breakpoint
CREATE INDEX `idx_library_refresh_due` ON `library_refresh_jobs` (`retry_at`,`photo_id`);