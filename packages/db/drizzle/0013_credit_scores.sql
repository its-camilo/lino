-- Lino: puntaje crediticio orientativo (Bancolombia, registrado a mano). Aditiva: no cambia tablas existentes.
-- Es solo una referencia que la persona escribe. Lino no lo consulta ni lo calcula.
-- Las tablas por usuario tienen RLS: user_id debe coincidir con app.current_user_id.

CREATE TABLE credit_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  score integer NOT NULL,
  recorded_on date NOT NULL,
  source text NOT NULL DEFAULT 'Bancolombia',
  created_at timestamptz DEFAULT now() NOT NULL,
  updated_at timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT credit_scores_score_check CHECK (score >= 0)
);
CREATE INDEX credit_scores_user_recorded_idx ON credit_scores (user_id, recorded_on, created_at);

-- audit_logs.entity_type no tiene CHECK en la base: el valor 'credit_score' se valida en el código (AuditEntityType).

ALTER TABLE credit_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_scores FORCE ROW LEVEL SECURITY;
CREATE POLICY credit_scores_isolation ON credit_scores
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE credit_scores TO lino_app;
