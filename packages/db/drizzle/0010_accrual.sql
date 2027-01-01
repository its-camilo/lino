-- Lino: tasa E.A. de las cajitas y rendimientos diarios (aditiva).
-- annual_rate_ea solo aplica a cajitas. CDT ya guarda su tasa en cdts.annual_rate_ea.
-- last_accrued_on es el último día civil (Bogotá) ya acumulado en el saldo propio.

ALTER TABLE accounts
  ADD COLUMN annual_rate_ea numeric(10, 6),
  ADD COLUMN last_accrued_on date;

-- Los saldos existentes ya incluyen sus rendimientos hasta hoy: no se cambia ningún saldo.
UPDATE accounts SET last_accrued_on = (now() AT TIME ZONE 'America/Bogota')::date;

ALTER TABLE accounts
  ADD CONSTRAINT accounts_annual_rate_check CHECK (
    annual_rate_ea IS NULL OR (annual_rate_ea >= 0 AND annual_rate_ea <= 1 AND kind = 'cajita')
  );
