-- Lino: orden personalizado de cuentas (aditiva).
-- sort_order ordena las hermanas bajo el mismo parent_id, raíces incluidas. Empieza en 0 en cada nivel.
-- La migración se aplica antes del despliegue: el código anterior inserta cuentas sin sort_order.
-- Por eso un trigger asigna el final del nivel en cada alta, cambio de padre o desarchivado.

ALTER TABLE accounts ADD COLUMN sort_order integer;

-- Las cuentas existentes conservan el orden en que se crearon (created_at, luego id).
-- Si RLS filtrara estas filas, SET NOT NULL falla y la transacción entera se revierte.
UPDATE accounts AS a
SET sort_order = r.position
FROM (
  SELECT id, row_number() OVER (PARTITION BY user_id, parent_id ORDER BY created_at, id) - 1 AS position
  FROM accounts
) AS r
WHERE a.id = r.id;

ALTER TABLE accounts ALTER COLUMN sort_order SET NOT NULL;
ALTER TABLE accounts ALTER COLUMN sort_order SET DEFAULT 0;

CREATE INDEX accounts_user_parent_order_idx ON accounts (user_id, parent_id, sort_order, created_at);

-- Asigna el final del nivel: máximo + 1 entre las hermanas del mismo usuario y padre (activas o archivadas).
-- Solo corre cuando la cuenta entra a un nivel: alta, cambio de padre o vuelta desde archivada.
-- Se ejecuta con SECURITY INVOKER: RLS filtra las hermanas y el padre como en cualquier consulta.
CREATE OR REPLACE FUNCTION assign_account_sort_order() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.user_id = OLD.user_id
     AND NEW.parent_id IS NOT DISTINCT FROM OLD.parent_id
     AND NOT (OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL) THEN
    RETURN NEW;
  END IF;

  -- Antes del candado de usuario, bloquea al padre con el mismo modo que la clave foránea.
  -- Así una reordenación o un cambio de padre no espera en cruz con un alta bajo ese mismo padre.
  IF NEW.parent_id IS NOT NULL THEN
    PERFORM 1 FROM accounts WHERE id = NEW.parent_id FOR KEY SHARE;
  END IF;

  -- Candado por usuario: dos altas o reordenaciones no calculan el mismo final a la vez.
  PERFORM pg_advisory_xact_lock(hashtextextended('lino_account_order:' || NEW.user_id, 0));

  SELECT COALESCE(MAX(a.sort_order) + 1, 0) INTO NEW.sort_order
  FROM accounts a
  WHERE a.user_id = NEW.user_id
    AND a.parent_id IS NOT DISTINCT FROM NEW.parent_id
    AND a.id IS DISTINCT FROM NEW.id;

  RETURN NEW;
END;
$$;

-- Su nombre va después de accounts_prevent_cycle: primero se validan el ciclo y el padre, luego se asigna el orden.
CREATE TRIGGER accounts_sort_order
  BEFORE INSERT OR UPDATE OF parent_id, user_id, archived_at ON accounts
  FOR EACH ROW EXECUTE FUNCTION assign_account_sort_order();
