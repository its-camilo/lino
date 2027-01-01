-- Lino: módulo Renta (M6). Aditiva: no cambia tablas existentes.
-- Las UVT y topes son globales (sin RLS). Los pendientes son por usuario y llevan RLS.

-- ---------- Parámetros tributarios por año gravable (global, sin RLS) ----------
-- Fuentes: UVT 2025 Res. DIAN 000193 de 4-dic-2024; UVT 2026 Res. DIAN 000238 de 15-dic-2025;
-- UVT 2027 Res. DIAN 000045 de 23-dic-2026. Topes: ET arts. 592 y 594-3; DUR 1625 de 2016 art. 1.6.1.13.2.7.
-- Límite de rentas exentas y deducciones: ET art. 336 (Ley 2277 de 2022, art. 7). Ganancias ocasionales: ET art. 314.

CREATE TABLE tax_years (
  year integer PRIMARY KEY,
  uvt_cop numeric(20, 4) NOT NULL,
  wealth_threshold_uvt integer NOT NULL DEFAULT 4500,
  income_threshold_uvt integer NOT NULL DEFAULT 1400,
  card_threshold_uvt integer NOT NULL DEFAULT 1400,
  purchases_threshold_uvt integer NOT NULL DEFAULT 1400,
  deposits_threshold_uvt integer NOT NULL DEFAULT 1400,
  exempt_deductions_cap_uvt integer NOT NULL DEFAULT 1340,
  exempt_deductions_cap_pct numeric(6, 4) NOT NULL DEFAULT '0.4000',
  occasional_gain_rate numeric(6, 4) NOT NULL DEFAULT '0.1500',
  resolution_ref text NOT NULL
);

INSERT INTO tax_years (year, uvt_cop, resolution_ref) VALUES
  (2025, 49799, 'Resolución DIAN 000193 del 4 de diciembre de 2024 (Diario Oficial 52.961)'),
  (2026, 52374, 'Resolución DIAN 000238 del 15 de diciembre de 2025'),
  (2027, 55673, 'Resolución DIAN 000045 del 23 de diciembre de 2026')
ON CONFLICT (year) DO NOTHING;

-- ---------- Pendientes de cualquier módulo (por usuario, con RLS) ----------

CREATE TABLE pending_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  module text NOT NULL,
  tax_year integer,
  kind text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  -- Regla que generó el pendiente. Único por usuario: lo resuelto o descartado no vuelve a abrirse.
  rule_key text NOT NULL,
  question text NOT NULL,
  answer text,
  status text NOT NULL DEFAULT 'open',
  resolution_audit_id uuid REFERENCES audit_logs (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CONSTRAINT pending_items_status_check CHECK (status IN ('open', 'resolved', 'dismissed')),
  CONSTRAINT pending_items_user_rule_uq UNIQUE (user_id, rule_key)
);
CREATE INDEX pending_items_user_status_year_idx ON pending_items (user_id, status, tax_year);

ALTER TABLE pending_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE pending_items FORCE ROW LEVEL SECURITY;
CREATE POLICY pending_items_isolation ON pending_items
  USING (user_id = current_setting('app.current_user_id', true))
  WITH CHECK (user_id = current_setting('app.current_user_id', true));

-- ---------- Permisos del rol de aplicación ----------
-- Las UVT solo las cambia el dueño de la migración: lino_app lee, no escribe.
-- Los ALTER DEFAULT PRIVILEGES de 0007 dan escritura a cualquier tabla nueva; aquí se quita.

REVOKE INSERT, UPDATE, DELETE ON TABLE tax_years FROM lino_app;
GRANT SELECT ON TABLE tax_years TO lino_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE pending_items TO lino_app;
