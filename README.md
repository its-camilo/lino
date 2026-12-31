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
- **Autenticación:** token personal en el encabezado `Authorization: Bearer <tu-token>`.

### 1. Crear un token

1. Entra a Lino y ve a **Perfil → Integraciones**.
2. En **Tokens del MCP de Lino**, escribe un nombre (por ejemplo, «Claude en mi Mac») y elige un permiso:
   - **`lino:read`** (solo lectura): el asistente consulta cuentas, movimientos, patrimonio, snapshots, tasas, bitácora y propuestas. No puede cambiar nada.
   - **`lino:write`** (lectura y escritura): además puede crear y editar datos de Lino. Incluye la lectura.
3. Copia el token en ese momento. Solo se muestra una vez. Si lo pierdes, revoca ese token y crea otro.

Para dejar de usar un token, pulsa **Revocar** en la misma pantalla. Deja de funcionar de inmediato y no se puede reactivar.

### 2. Configurar el cliente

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

### 3. Confirmar las escrituras

En **Perfil → Ajustes**, la opción **Pedir confirmación antes de que la IA escriba** viene activa por defecto. Con ella activa, cada escritura que pida un asistente no se aplica de inmediato. Queda en **Perfil → Pendientes** con su resumen, la herramienta y el token que la propuso. Apruébala para aplicarla o recházala. Rechazar no cambia ningún saldo.

Si desactivas la opción, las escrituras se aplican directo. Igual quedan registradas en la bitácora.

### 4. Revisar y revertir en la bitácora

**Perfil → Bitácora** lista las acciones de la web, de los asistentes y de las propuestas aprobadas. Cada entrada indica si está **Activa** o **Revertida**.

Revertir una entrada restaura el estado anterior y marca la entrada como revertida en una sola transacción. Si la reversión no es posible (por ejemplo, una cuenta con movimientos que dependen de ella), Lino muestra el motivo y no cambia nada. La reversión queda registrada como una acción más.

### Alcance

- El MCP de Lino nunca mueve dinero.
- No tiene escritura sobre bancos, Binance ni IBKR. Esas integraciones son solo de lectura.
- Hoy la autenticación usa tokens Bearer personales. OAuth 2.1 queda como siguiente paso.

## Licencia

MIT. Ver [LICENSE](./LICENSE).
