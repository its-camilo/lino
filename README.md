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

## Integraciones: Binance e IBKR

Lino lee saldos de Binance e Interactive Brokers (IBKR). Solo lee: nunca opera ni mueve dinero. Las claves se cifran en el servidor y la API nunca las devuelve completas. Para conectar ambas, ve a **Perfil → Integraciones**.

### Binance: clave de solo lectura

1. En Binance, entra a **Gestión de API** y crea una clave generada por el sistema.
2. En **Editar restricciones**, deja marcado solo **Enable Reading**. Lino rechaza la clave si tiene retiros, transferencias (internas o universales), margin, futuros, opciones, trading spot o portfolio margin.
3. No restrinjas la clave por IP. Lino corre en Vercel, que no tiene IP fija.
4. Pega la API key y el API secret en Perfil. Lino verifica la clave antes de guardarla.

Lino lee Spot, Funding y Simple Earn (flexible y bloqueado). Si la clave no tiene permiso para Funding o Earn, esa billetera no entra en el total y Perfil muestra un aviso.

Las rutas que hablan con Binance corren en la región `gru1` (São Paulo), porque `api.binance.com` bloquea las IPs de EE. UU. (HTTP 451). La región está fijada en `apps/web/vercel.json`.

### IBKR: Activity Flex Query y token

1. En Client Portal, abre **Performance & Reports → Flex Queries**.
2. Crea una **Activity Flex Query** con estos ajustes:
   - **Formato:** XML.
   - **Cuentas:** incluye todas las cuentas que quieras sincronizar.
   - **Secciones:**
     - **Account Information**, con los campos Account ID, Account Alias, Model, Currency y Name.
     - **Open Positions Summary**.
     - **Cash Report**.
     - **Net Asset Value (NAV) in Base**.
   - **Display Account Alias in Place of Account ID:** **No**. Lino necesita el Account ID real para identificar cada cuenta.
3. Guarda la query y copia su **Query ID**.
4. Ve a **Flex Web Service Configuration** y genera un token. Vence en un año como máximo. Si guardas su fecha de vencimiento, Lino avisa 30 días antes.
5. En Perfil, pega el token y el Query ID.

El token solo descarga reportes. No puede operar.

### Cómo se mapean las cuentas

- **Binance:** una sola cuenta, **Binance** (cripto). Tiene un holding por activo, con la cantidad sumada de Spot, Funding y Earn. Su saldo es la suma en USD de esos holdings. No hay subcuentas por billetera. Las subcuentas `binance:spot` y `binance:funding` de versiones anteriores se archivan en la siguiente sincronización.
- **IBKR:** una cuenta raíz, **IBKR** (broker), con una subcuenta por portafolio. Cada `FlexStatement` del reporte es un portafolio con su propio saldo, posiciones y efectivo. Su referencia externa es `ibkr:<accountId>`.
- **Nombre del portafolio de IBKR:** se toma de `accountAlias`. Si no viene, se usa `name`. Si tampoco, queda `IBKR <accountId>`.
- **Un solo portafolio:** si el reporte trae un solo `FlexStatement`, queda un solo portafolio bajo IBKR.
- **Renombrar:** en Perfil, dentro de la tarjeta de IBKR, ponle a cada portafolio un nombre que reconozcas. El nombre no cambia la referencia de IBKR ni los saldos. La sincronización no lo vuelve a sobrescribir.
- **Mover posiciones:** no hace falta. Lino no mueve posiciones entre portafolios, porque cada cuenta IBKR ya es un portafolio separado.

Sincroniza con **Sincronizar ahora** o deja que el trabajo nocturno lo haga. Cada sincronización reemplaza los holdings de la cuenta por lo que leyó del proveedor.

## Declaración de renta (módulo Renta)

Renta arma un **borrador de apoyo** de la declaración de renta de una persona natural con lo que registras en Lino: obligación de declarar, borrador 210, exógena propia y pendientes. Lino no presenta declaraciones ante la DIAN ni es asesoría tributaria definitiva. Revisa siempre el borrador con un contador.

- **Activar:** `MODULE_RENTA=true`. Viene apagado por defecto. Con el módulo apagado, las rutas responden 404 y sus herramientas MCP no se registran.
- **Dónde está:** el botón de Renta en la barra superior (con el número de pendientes abiertos), la pantalla `/renta` y Perfil → Declaración de renta.
- **Años:** 2025, 2026 y 2027, con sus UVT y topes en la tabla `tax_years`.

### Fuentes de los datos fiscales

| Dato | Valor | Fuente |
| --- | --- | --- |
| UVT 2025 | $49.799 | Resolución DIAN 000193 del 4 de diciembre de 2024 (Diario Oficial 52.961). [Normograma DIAN](https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0193_2024.htm) |
| UVT 2026 | $52.374 | Resolución DIAN 000238 del 15 de diciembre de 2025. [Normograma DIAN](https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0238_2025.htm) |
| UVT 2027 | $55.673 | Resolución DIAN 000045 del 23 de diciembre de 2026. Confirmada en la prensa que cubrió la resolución y en el [proyecto publicado por la DIAN el 25 de noviembre de 2026](https://www.dian.gov.co/Prensa/Paginas/NN-Proyecto-de-Resolucion-25-11-2026.aspx). Cotejar el texto firmado en el normograma antes de usarla para una declaración. |
| Topes para declarar | 4.500 UVT de patrimonio bruto; 1.400 UVT de ingresos brutos (desde), consumos con tarjeta, compras y consignaciones (más de) | Estatuto Tributario arts. 592 y 594-3; DUR 1625 de 2016, art. 1.6.1.13.2.7 |
| Tabla marginal | 0 % hasta 1.090 UVT; luego 19 %, 28 %, 33 %, 35 %, 37 % y 39 % | Art. 241 ET, Ley 2010 de 2019, art. 34 |
| Rentas exentas y deducciones | El menor entre 40 % del ingreso neto y 1.340 UVT | Art. 336 ET, Ley 2277 de 2022, art. 7 |
| Ganancias ocasionales | 15 % | Art. 314 ET, Ley 2277 de 2022 |
| Patrimonio en moneda extranjera | TRM oficial del 31 de diciembre del año gravable | Art. 269 ET. TRM de [datos.gov.co](https://www.datos.gov.co/resource/ceyp-9c7c.json) |
| Comparación patrimonial | Aumento del patrimonio líquido frente a las rentas registradas | Arts. 236 a 239 ET |

Las referencias a artículos vienen de la especificación del proyecto (spec v1.1, sección 6.5). Verifícalas con un contador antes de presentar algo.

### Qué calcula

- **Obligación de declarar:** cinco criterios con su valor en COP y en UVT. Basta con que uno se cumpla.
- **Borrador 210:** patrimonio bruto, deudas y patrimonio líquido al 31 de diciembre; cédula general (trabajo, capital y no laborales); ingresos no constitutivos; rentas exentas con tope; renta líquida; impuesto del art. 241; ganancias ocasionales; retenciones y saldo. Cada línea trae su fórmula, su artículo y los movimientos que la componen.
- **Exógena propia:** movimientos agrupados por concepto, contraparte, categoría fiscal y cuenta, con el patrimonio de cada cuenta al cierre.
- **Pendientes:** preguntas que faltan para completar el borrador. Por ejemplo, un ingreso sin contraparte, un movimiento sin descripción o sin categoría, una transferencia con un solo lado, un CDT con rendimientos sin retención, una cuenta en dólares sin TRM del 31 de diciembre y una diferencia patrimonial de más de 10 UVT. Se responden en la pantalla de Renta, en Perfil o con el Asistente (`/asistente?modo=renta`). Cada respuesta queda en la bitácora.
- **CSV:** `Exportar CSV` en la pantalla de Renta entrega el borrador y la exógena para el contador. Es UTF-8 con BOM, y las celdas de texto que empiezan con `=`, `+`, `-` o `@` se neutralizan.

### Supuestos y límites

- Las cifras salen solo de lo que hay en Lino. Si tienes ingresos o cuentas fuera de Lino, el borrador no los incluye.
- Los códigos de línea (`PAT-01`, `ING-02`, …) son internos. No son números de casilla oficiales del Formulario 210; eso queda para el contador.
- Un rendimiento sin categoría se trata como renta de capital. Un ingreso sin categoría no entra en la cédula general hasta clasificarlo.
- Las consignaciones cuentan ingresos, rendimientos y transferencias que entran a cuentas financieras. Confirma ese criterio con el contador.
- Para el año en curso, el patrimonio usa saldos actuales y el borrador es provisional.
- Si falta una TRM o una foto de saldos, el borrador queda marcado como incompleto.

## Licencia

MIT. Ver [LICENSE](./LICENSE).

## App iOS (apps/ios)

La app es SwiftUI para iOS 26, con Liquid Glass. El paquete `Packages/LinoCore` tiene los modelos, el formato de montos y las pruebas.

### Requisitos

- macOS con Xcode 26 o superior (iOS 26 SDK).
- XcodeGen: `brew install xcodegen`.

### Generar y abrir el proyecto

```bash
cd apps/ios
xcodegen generate
open Lino.xcodeproj
```

`Lino.xcodeproj` sale de `project.yml`, así que no se versiona. Vuelve a generarlo cada vez que cambies `project.yml`.

### Firma y esquema

- Bundle id: `com.itscamilo.lino`.
- Esquema: `Lino`.
- En Xcode, elige el target `Lino` → **Signing & Capabilities** → marca **Automatically manage signing** y selecciona tu **Team**. El repo no guarda identidades de firma.

### Compilar y exportar el IPA

1. Para probar, elige el esquema `Lino` y un simulador o tu iPhone, y pulsa **Run** (Debug).
2. Para archivar, elige **Any iOS Device** y luego **Product → Archive** (Release).
3. En el Organizer, pulsa **Distribute App**, elige el método (Development o Ad Hoc para instalar en tu equipo) y termina con **Export**. Xcode deja `Lino.ipa` en la carpeta que elijas.

### Inicio de sesión

La app usa el cliente OAuth nativo `lino-ios`, con redirect `com.itscamilo.lino:/callback`. El backend ya lo acepta gracias a la migración `0014_ios_oauth_client.sql`.
