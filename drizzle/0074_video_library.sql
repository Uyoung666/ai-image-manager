ALTER TABLE `folders` ADD `video_scanned` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `photos` ADD `media_type` text DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE `photos` ADD `duration_ms` integer;--> statement-breakpoint
ALTER TABLE `photos` ADD `video_codec` text;--> statement-breakpoint
ALTER TABLE `photos` ADD `audio_codec` text;--> statement-breakpoint
ALTER TABLE `photos` ADD `frame_rate` real;--> statement-breakpoint
ALTER TABLE `photos` ADD `video_bitrate` integer;--> statement-breakpoint
ALTER TABLE `photos` ADD `video_preview_revision` integer;--> statement-breakpoint
CREATE INDEX `idx_photos_media_type` ON `photos` (`media_type`);