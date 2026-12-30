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

## Licencia

MIT. Ver [LICENSE](./LICENSE).
