# Lino: reglas del proyecto

Fuente de verdad del producto: `/workspace/lino-docs/spec.md` (v1.1). Si una regla de este archivo contradice el spec, pregunta antes de cambiar código.

## Idioma

- Todo el copy de la UI va en español colombiano: "Continuar con Google", "Cerrar sesión", "Pendientes". Evita el voseo y los anglicismos.
- Código, identificadores, nombres de tablas y variables de entorno van en inglés, salvo los términos del dominio que el spec ya usa en español (`cuentas`, `renta`, `cajita`, `pendientes`).
- Los comentarios van en español, cortos.

## Arquitectura modular

- Monorepo pnpm: `apps/web`, `packages/core`, `packages/modules`, `packages/contracts`, `packages/db`, `packages/design-tokens`.
- `packages/core` (auth, árbol de cuentas, FX, snapshots, auditoría, idempotencia) no importa de `packages/modules`.
- Cada módulo vive en `packages/modules/<id>/` y se registra en un solo lugar. Declara su `ModuleManifest` (ver `packages/contracts`) con flag `MODULE_<ID>`.
- Apps y módulos consumen `packages/contracts` para validar entradas y salidas. No dupliques esquemas.

## Datos y seguridad

- Neon Postgres con RLS en cada tabla de usuario: `user_id = current_setting('app.current_user_id')`.
- Montos, tasas y FX como texto decimal (`numeric` en Postgres). No uses `number` para dinero.
- Toda escritura exige `idempotencyKey` y deja registro en `audit_logs`.
- Integraciones externas son solo lectura. Lino nunca mueve dinero.
- Autenticación: solo Google con Better Auth. No agregues contraseñas ni registro por correo.
- Cero secretos en el repo. Solo `.env.example` con nombres y sin valores. Los secretos viven en variables de entorno y en Vercel.
- Seeds sintéticos. Nada de datos personales reales en el repo.

## Código

- TypeScript estricto (`tsconfig.base.json`). No uses `any` ni `@ts-ignore` sin una razón escrita.
- Valida todo input en la frontera con Zod.
- Código simple. Primero resta; no agregues capas, abstracciones ni configuración que nadie usa todavía.
- No agregues dependencias sin motivo claro.

## Temas y tokens

- Tres temas: `claro` (por defecto), `oscuro` y `buckme`.
- `packages/design-tokens/tokens.json` es la única fuente de colores. Nunca escribas hex en componentes: usa `var(--lino-*)` desde `generated/tokens.css`.
- Después de cambiar tokens, corre `pnpm tokens:generate` y versiona los archivos generados.
- iOS usa `LinoTokens.swift` generado. No edites ese archivo a mano.

## Repo público

- `its-camilo/lino` es público. Antes de cada commit o push revisa que no haya secretos, datos personales ni capturas con saldos reales.
- Licencia MIT.

## Seguridad del entorno (obligatorio)

- Nunca leas, listes, inspecciones ni imprimas variables de entorno (`env`, `printenv`, `process.env`, `set`, etc.) ni archivos `.env`, `.env.local` o similares.
- Si necesitas saber qué variables usa el proyecto, consulta únicamente `.env.example` o `apps/web/src/server/env.ts`.
