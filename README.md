# Lino

Lino es una app de finanzas personales para web e iOS. Cuentas con árbol de profundidad arbitraria (cajitas, CDTs, portafolios), multimoneda (COP por defecto), análisis de la variación del patrimonio, borrador de declaración de renta y un asistente con IA. Lino solo lee las integraciones externas (Binance, IBKR) y nunca mueve dinero.

## Stack

- **Web y API:** Next.js (App Router, TypeScript) en Vercel.
- **Base de datos:** Neon Postgres con Row Level Security por `user_id`. ORM: Drizzle.
- **Autenticación:** Better Auth, solo con Google.
- **iOS:** SwiftUI para iOS 26.
- **IA:** Gemini API.
- **Validación:** Zod.

## Estructura del monorepo

```text
apps/
  web/            Web, API y cron (Next.js App Router, M1)
packages/
  contracts/      Esquemas Zod y tipos compartidos
  core/           Núcleo: cuentas, FX, snapshots, auditoría
  modules/        Módulos de dominio (cuentas, inicio, análisis, renta, ...)
  db/             Drizzle, migraciones y RLS
  design-tokens/  Tokens de marca y generador de CSS y SwiftUI
```

## Desarrollo local

Requisitos: Node.js 22 o superior y pnpm 10.

```bash
corepack enable
pnpm install
cp .env.example .env.local   # completa los valores localmente
pnpm tokens:generate         # regenera los tokens de marca
pnpm typecheck
```

Para correr la web con datos reales, define en `.env.local` las variables de `.env.example` y aplica las migraciones con `pnpm --filter @lino/db db:migrate`.

Los scripts `dev`, `build`, `lint`, `test`, `db:generate` y `db:migrate` ejecutan el mismo comando en cada paquete que lo defina.

## Conectar un asistente al MCP de Lino

Lino expone un servidor MCP para que un asistente consulte tus datos y, si tú lo autorizas, proponga o haga cambios.

- **URL del servidor:** `https://lino-finanzas.vercel.app/api/mcp`
- **Transporte:** Streamable HTTP, en modo stateless. Cada petición se resuelve por sí sola; no hay sesión que mantener.
- **Autenticación:** dos opciones. Elige la que soporte tu asistente:
  - **A. Token personal:** encabezado `Authorization: Bearer <tu-token>`.
  - **B. OAuth 2.1:** el asistente te lleva a iniciar sesión en Lino y tú eliges los permisos.

### Opción A: token personal

#### 1. Crear un token

1. Entra a Lino y ve a **Perfil → Integraciones**.
2. En **Tokens del MCP de Lino**, escribe un nombre (por ejemplo, «Claude en mi Mac») y elige un permiso:
   - **`lino:read`** (solo lectura): el asistente consulta cuentas, movimientos, patrimonio, snapshots, tasas, bitácora y propuestas. No puede cambiar nada.
   - **`lino:write`** (lectura y escritura): además puede crear y editar datos de Lino. Incluye la lectura.
3. Copia el token en ese momento. Solo se muestra una vez. Si lo pierdes, revoca ese token y crea otro.

Para dejar de usar un token, pulsa **Revocar** en la misma pantalla. Deja de funcionar de inmediato y no se puede reactivar.

#### 2. Configurar el cliente

Ejemplo para un cliente MCP remoto. Los nombres de los campos cambian según la aplicación, así que revisa su documentación:

```json
{
  "mcpServers": {
    "lino": {
      "type": "http",
      "url": "https://lino-finanzas.vercel.app/api/mcp",
      "headers": {
        "Authorization": "Bearer <tu-token>"
      }
    }
  }
}
```

Reemplaza `<tu-token>` por el token que copiaste. No subas ese archivo a un repositorio.

### Opción B: OAuth 2.1

No tienes que crear nada en Lino. El cliente descubre el servidor solo a partir de la URL.

1. Agrega `https://lino-finanzas.vercel.app/api/mcp` en tu asistente, sin token. Si el cliente soporta OAuth, abre tu navegador.
2. Inicia sesión en Lino con tu cuenta de Google.
3. En la pantalla de consentimiento revisa el nombre de la aplicación y elige los permisos:
   - **Ver tus cuentas, movimientos y saldos** (`lino:read`).
   - **Crear y editar datos de Lino** (`lino:write`).

   Vienen marcados según lo que pida el asistente. Pulsa **Permitir**. Lino nunca mueve dinero ni escribe en tus bancos, Binance o IBKR.
4. El asistente guarda la autorización. Sus tokens duran una hora y se renuevan solos con un refresh token de 30 días. Cada renovación invalida el refresh anterior.

Para desconectar una aplicación, ve a **Perfil → Integraciones → Aplicaciones conectadas (OAuth)** y pulsa **Revocar**. Su acceso deja de funcionar de inmediato.

Lino registra cada aplicación OAuth por su nombre. Las escrituras que haga una aplicación OAuth aparecen en **Perfil → Pendientes** y en la bitácora con ese mismo nombre.

Los endpoints de descubrimiento son `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server` y `/.well-known/openid-configuration`. El registro dinámico está en `/api/oauth/register`.

### Confirmar las escrituras

En **Perfil → Ajustes**, la opción **Pedir confirmación antes de que la IA escriba** viene activa por defecto. Con ella activa, cada escritura que pida un asistente no se aplica de inmediato. Queda en **Perfil → Pendientes** con su resumen, la herramienta y el token o la aplicación que la propuso. Apruébala para aplicarla o recházala. Rechazar no cambia ningún saldo.

Si desactivas la opción, las escrituras se aplican directo. Igual quedan registradas en la bitácora.

### Revisar y revertir en la bitácora

**Perfil → Bitácora** lista las acciones de la web, de los asistentes y de las propuestas aprobadas. Cada entrada indica si está **Activa** o **Revertida**.

Revertir una entrada restaura el estado anterior y marca la entrada como revertida en una sola transacción. Si la reversión no es posible (por ejemplo, una cuenta con movimientos que dependen de ella), Lino muestra el motivo y no cambia nada. La reversión queda registrada como una acción más.

### Alcance

- El MCP de Lino nunca mueve dinero.
- No tiene escritura sobre bancos, Binance ni IBKR. Esas integraciones son solo de lectura.
- Hay dos formas de autenticación: token personal y OAuth 2.1. Las dos pueden convivir.

## Licencia

MIT. Ver [LICENSE](./LICENSE).
