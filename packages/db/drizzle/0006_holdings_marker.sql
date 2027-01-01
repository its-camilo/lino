-- Lino: marca de foto de holdings por día (M4). Aditiva.
-- Distingue un día con foto de holdings vacía (inicio sin activos) de un día anterior a la foto, sin fila.
-- Los días que ya existen quedan en false: no tienen foto de holdings.

ALTER TABLE daily_snapshots ADD COLUMN holdings_snapshotted boolean NOT NULL DEFAULT false;
