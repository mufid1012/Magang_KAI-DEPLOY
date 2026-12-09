-- Additive: jeda inspeksi PPJ dan indeks awal segmen rute setelah jeda.
ALTER TABLE `tracking` ADD COLUMN `route_breaks` JSON NULL;
CREATE TABLE `tracking_pause` (
  `id` INT NOT NULL AUTO_INCREMENT, `tracking_id` INT NOT NULL,
  `paused_at` DATETIME(3) NOT NULL, `resumed_at` DATETIME(3) NULL,
  `reason` VARCHAR(100) NOT NULL, `note` VARCHAR(500) NULL,
  `pause_lat` DOUBLE NULL, `pause_lng` DOUBLE NULL, `resume_lat` DOUBLE NULL, `resume_lng` DOUBLE NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX `tracking_pause_tracking_id_resumed_at_idx`(`tracking_id`, `resumed_at`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `tracking_pause` ADD CONSTRAINT `tracking_pause_tracking_id_fkey` FOREIGN KEY (`tracking_id`) REFERENCES `tracking`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
