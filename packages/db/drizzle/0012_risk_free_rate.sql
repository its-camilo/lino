-- Lino: tasa libre de riesgo manual por usuario (aditiva). Null: se usa la automática.
-- Solo user_settings; accounts no cambia. Las filas existentes quedan en null.

ALTER TABLE user_settings
  ADD COLUMN risk_free_rate_ea numeric(10, 6);

ALTER TABLE user_settings
  ADD CONSTRAINT user_settings_risk_free_rate_check CHECK (
    risk_free_rate_ea IS NULL OR (risk_free_rate_ea >= 0 AND risk_free_rate_ea <= 1)
  );
