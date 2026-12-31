import type { McpScope } from "@lino/contracts";
import type { ConsentView } from "@/server/oauth/authorize";
import { LinoLogo } from "@/shell/logo";
import { decideAuthorization } from "./decision-action";

const SCOPE_OPTIONS: Array<{ scope: McpScope; label: string }> = [
  { scope: "lino:read", label: "Ver tus cuentas, movimientos y saldos" },
  { scope: "lino:write", label: "Crear y editar datos de Lino" },
];

// Pantalla de consentimiento. Muestra solo los permisos que pidió el cliente, marcados por defecto.
export function ConsentScreen({ view }: { view: ConsentView }) {
  return (
    <main className="login-page">
      <section className="login-card consent-card" aria-labelledby="consent-title">
        <LinoLogo size={48} />
        <h1 id="consent-title" className="consent-title">
          «{view.clientName}» quiere acceder a tu Lino
        </h1>
        <p className="muted consent-user">
          Con la cuenta <strong>{view.user.email}</strong>
        </p>

        <form action={decideAuthorization} className="consent-form">
          {view.fields.map((field) => (
            <input key={field.name} type="hidden" name={field.name} value={field.value} />
          ))}

          <fieldset className="consent-scopes">
            <legend>Permisos</legend>
            {SCOPE_OPTIONS.map((option) => (
              <label key={option.scope} className="consent-option">
                <input
                  type="checkbox"
                  name="allow_scope"
                  value={option.scope}
                  defaultChecked={view.requested.includes(option.scope)}
                />
                <span>
                  {option.label}
                  <small className="muted">{option.scope}</small>
                </span>
              </label>
            ))}
          </fieldset>

          <p className="notice">Lino nunca mueve dinero ni escribe en tus bancos, Binance o IBKR.</p>

          <div className="consent-actions">
            <button type="submit" name="decision" value="deny" className="btn">
              Cancelar
            </button>
            <button type="submit" name="decision" value="allow" className="btn btn-primary">
              Permitir
            </button>
          </div>
        </form>

        <p className="notice">Puedes revocar este acceso en Perfil → Integraciones.</p>
      </section>
    </main>
  );
}

// Página de error cuando no se puede redirigir de forma segura al cliente.
export function OAuthErrorScreen({ message }: { message: string }) {
  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="oauth-error-title">
        <LinoLogo size={48} />
        <h1 id="oauth-error-title" className="consent-title">
          No podemos autorizar esta solicitud
        </h1>
        <p className="error-text" role="alert">
          {message}
        </p>
        <p className="notice">Vuelve a la aplicación e intenta de nuevo.</p>
      </section>
    </main>
  );
}
