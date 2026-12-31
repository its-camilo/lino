-- Lino: nombre personalizado de una cuenta sincronizada (portafolio de IBKR).
-- Si es true, la sincronización conserva el nombre y solo actualiza saldos y holdings.

ALTER TABLE accounts ADD COLUMN name_custom boolean DEFAULT false NOT NULL;
