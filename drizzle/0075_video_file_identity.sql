ALTER TABLE `photos` ADD `video_file_id` text;--> statement-breakpoint
CREATE INDEX `idx_photos_video_file_id` ON `photos` (`video_file_id`);