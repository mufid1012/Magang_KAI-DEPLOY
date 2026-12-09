-- Additive: asal foto (kamera/galeri) dan foto tambahan per laporan.
ALTER TABLE `tracking` ADD COLUMN `foto_awal_sumber` VARCHAR(10) NULL, ADD COLUMN `foto_selesai_sumber` VARCHAR(10) NULL;
ALTER TABLE `laporan` ADD COLUMN `foto_sumber` VARCHAR(10) NULL;
CREATE TABLE `laporan_foto` (
  `id` INT NOT NULL AUTO_INCREMENT, `laporan_id` INT NOT NULL, `urutan` INT NOT NULL,
  `foto` LONGTEXT NOT NULL, `sumber` VARCHAR(10) NULL, `client_id` VARCHAR(40) NOT NULL,
  `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE INDEX `laporan_foto_laporan_id_client_id_key`(`laporan_id`, `client_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `laporan_foto` ADD CONSTRAINT `laporan_foto_laporan_id_fkey` FOREIGN KEY (`laporan_id`) REFERENCES `laporan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
