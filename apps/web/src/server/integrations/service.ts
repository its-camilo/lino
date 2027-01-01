import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  type CurrencyCode,
  type HoldingDto,
  type IntegrationAccountDto,
  type IntegrationProvider,
  IntegrationProviderSchema,
  type IntegrationStatusDto,
  type NativeCurrency,
  type RenameIntegrationAccountInput,
  type SaveBinanceInput,
  type SaveIbkrInput,
  type SyncResultDto,
  z,
} from "@lino/contracts";
import { bogotaDate, dec, FxRateNotFoundError, type FxRateLookup, MONEY_SCALE, mul, resolveFxRate, round, toFixed } from "@lino/core";
import {
  accountHoldings,
  accounts,
  assetPrices,
  type Db,
  type DbTransaction,
  integrationCredentials,
  withUserContext,
} from "@lino/db";
import { type AuditActor, findPriorWrite, idempotentWrite, recordAuditFact, replayWrite, type WriteContext, type WriteOutcome, type WriteResult } from "../audit";
import { toMoney } from "../accounts";
import { ApiError } from "../errors";
import { loadFxRates } from "../fx";
import { decryptJson, encryptJson } from "../crypto-box";
import { getNativeCurrency } from "../settings";
import { type BinanceCredentials, readBinance, verifyBinance } from "./binance";
import { type IbkrCredentials, readIbkr, verifyIbkr } from "./ibkr";
import type { IntegrationDeleteResultDto, IntegrationPreviewDto } from "@/lib/dto";
import { ProviderError, type ProviderDeps, type ProviderSnapshot, type SyncHoldingInput } from "./types";

// Servicio de integraciones de solo lectura. Cada escritura sigue la bitácora de Lino.
// Las llamadas a Binance o IBKR ocurren fuera de las transacciones de la base de datos.

export const PROVIDER_NAMES: Record<IntegrationProvider, string> = {
  binance: "Binance",
  ibkr: "Interactive Brokers",
};

export const SYSTEM_ACTOR: AuditActor = { actorType: "system", actorLabel: "cron" };
export const UI_ACTOR: AuditActor = { actorType: "ui", actorLabel: "web" };

// El nombre de la herramienta incluye el proveedor: una clave de idempotencia usada para Binance
// no puede devolver el resultado de IBKR. La bitácora compara el nombre exacto y responde 409.
export const syncTool = (provider: IntegrationProvider) => `integrations.sync.${provider}`;
const saveTool = (provider: IntegrationProvider) => `integrations.save.${provider}`;
const deleteTool = (provider: IntegrationProvider) => `integrations.delete.${provider}`;
const renameTool = (provider: IntegrationProvider) => `integrations.rename.${provider}`;

const EXPIRY_WARNING_DAYS = 30;
const MS_PER_DAY = 86_400_000;

// Formas del payload cifrado. Se validan al descifrar: un registro dañado no llega a las APIs.
const StoredBinance = z.object({ apiKey: z.string().min(1), apiSecret: z.string().min(1) });
const StoredIbkr = z.object({ token: z.string().min(1), queryId: z.string().min(1) });

export type StoredCredentials = { provider: "binance"; creds: BinanceCredentials } | { provider: "ibkr"; creds: IbkrCredentials };

export type CredentialRow = typeof integrationCredentials.$inferSelect;

// Contexto de los datos cifrados: ata el texto cifrado a un usuario y a un proveedor.
function sealContext(userId: string, provider: IntegrationProvider): string {
  return `${userId}:${provider}`;
}

function parseProvider(value: string): IntegrationProvider {
  const parsed = IntegrationProviderSchema.safeParse(value);
  if (!parsed.success) throw new ApiError(404, "No encontrado");
  return parsed.data;
}

export function readStored(row: CredentialRow, userId: string): StoredCredentials {
  const provider = parseProvider(row.provider);
  const box = { ciphertext: row.encryptedPayload, iv: row.iv, authTag: row.authTag };
  if (provider === "binance") {
    const payload = decryptJson(box, sealContext(userId, provider), (raw) => StoredBinance.parse(raw));
    return { provider, creds: { apiKey: payload.apiKey, apiSecret: payload.apiSecret } };
  }
  const payload = decryptJson(box, sealContext(userId, provider), (raw) => StoredIbkr.parse(raw));
  return { provider, creds: { token: payload.token, queryId: payload.queryId } };
}

function readProvider(stored: StoredCredentials, deps: ProviderDeps): Promise<ProviderSnapshot> {
  return stored.provider === "binance" ? readBinance(stored.creds, deps) : readIbkr(stored.creds, deps);
}

export async function findCredentialRow(tx: DbTransaction, userId: string, provider: IntegrationProvider): Promise<CredentialRow | undefined> {
  const [row] = await tx
    .select()
    .from(integrationCredentials)
    .where(and(eq(integrationCredentials.userId, userId), eq(integrationCredentials.provider, provider)))
    .limit(1);
  return row;
}

// Datos sin secretos para la bitácora y la UI. Nunca incluye el payload cifrado ni la clave completa.
function credentialSummary(row: CredentialRow): Record<string, unknown> {
  return {
    provider: row.provider,
    keyHint: row.keyHint,
    status: row.status,
    expiresAt: row.expiresAt,
    lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
  };
}

function daysUntil(date: string, today: string): number {
  return Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / MS_PER_DAY);
}

export function toStatusDto(provider: IntegrationProvider, row: CredentialRow | undefined, today: string): IntegrationStatusDto {
  if (!row) {
    return {
      provider,
      configured: false,
      keyHint: null,
      status: null,
      lastSyncAt: null,
      lastError: null,
      expiresAt: null,
      expiresSoon: false,
    };
  }
  return {
    provider,
    configured: true,
    keyHint: row.keyHint,
    status: row.status as IntegrationStatusDto["status"],
    lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
    lastError: row.lastError,
    expiresAt: row.expiresAt,
    expiresSoon: row.expiresAt !== null && daysUntil(row.expiresAt, today) <= EXPIRY_WARNING_DAYS,
  };
}

// Estado de los dos proveedores, configurados o no. Sin secretos.
export async function readIntegrationStatus(tx: DbTransaction, userId: string, now: Date = new Date()): Promise<IntegrationStatusDto[]> {
  const today = bogotaDate(now.toISOString());
  const rows = await tx.select().from(integrationCredentials).where(eq(integrationCredentials.userId, userId));
  return (["binance", "ibkr"] as const).map((provider) => toStatusDto(provider, rows.find((row) => row.provider === provider), today));
}

export function listIntegrationStatus(db: Db, userId: string, now: Date = new Date()): Promise<IntegrationStatusDto[]> {
  return withUserContext(db, userId, (tx) => readIntegrationStatus(tx, userId, now));
}

// Ejecuta una escritura con llamadas externas. Primero busca un reintento ya hecho, para no repetir
// las llamadas. Después llama a la API fuera de la transacción y, por último, escribe con bitácora.
async function externalWrite<E, R>(
  db: Db,
  ctx: WriteContext,
  fetchExternal: () => Promise<E>,
  apply: (tx: DbTransaction, external: E) => Promise<WriteOutcome<R>>,
): Promise<WriteResult<R>> {
  const prior = await withUserContext(db, ctx.userId, (tx) => findPriorWrite(tx, ctx.userId, ctx.idempotencyKey));
  if (prior) return replayWrite<R>(prior, ctx.toolName);

  const external = await fetchExternal();
  return withUserContext(db, ctx.userId, (tx) => idempotentWrite(tx, ctx, () => apply(tx, external)));
}

// ---------- Guardar y borrar credenciales ----------

// Verifica la clave antes de cifrarla. Si la verificación falla, no se guarda nada.
export function saveIntegration(
  db: Db,
  userId: string,
  input: { provider: "binance"; body: SaveBinanceInput } | { provider: "ibkr"; body: SaveIbkrInput },
  actor: AuditActor,
  deps: ProviderDeps = {},
): Promise<WriteResult<IntegrationStatusDto>> {
  const ctx: WriteContext = {
    ...actor,
    userId,
    toolName: saveTool(input.provider),
    entityType: "integration",
    idempotencyKey: input.body.idempotencyKey,
  };

  if (input.provider === "binance") {
    const { apiKey, apiSecret } = input.body;
    const stored = { apiKey, apiSecret };
    return saveSealed(db, userId, ctx, {
      provider: "binance",
      stored,
      keyHint: apiKey.slice(-4),
      expiresAt: null,
      verify: () => verifyBinance(stored, deps),
    });
  }

  const { token, queryId, expiresAt } = input.body;
  const stored = { token, queryId };
  return saveSealed(db, userId, ctx, {
    provider: "ibkr",
    stored,
    keyHint: token.slice(-4),
    expiresAt: expiresAt ?? null,
    verify: () => verifyIbkr(stored, deps),
  });
}

interface SealArgs {
  provider: IntegrationProvider;
  stored: Record<string, string>;
  keyHint: string;
  expiresAt: string | null;
  verify: () => Promise<void>;
}

function saveSealed(db: Db, userId: string, ctx: WriteContext, args: SealArgs): Promise<WriteResult<IntegrationStatusDto>> {
  return externalWrite(db, ctx, args.verify, async (tx) => {
    const existing = await findCredentialRow(tx, userId, args.provider);
    const sealed = encryptJson(args.stored, sealContext(userId, args.provider));
    const now = new Date();
    const values = {
      userId,
      provider: args.provider,
      encryptedPayload: sealed.ciphertext,
      iv: sealed.iv,
      authTag: sealed.authTag,
      keyHint: args.keyHint,
      expiresAt: args.expiresAt,
      status: "ok",
      lastError: null,
      updatedAt: now,
    };
    const [row] = await tx
      .insert(integrationCredentials)
      .values(values)
      .onConflictDoUpdate({ target: [integrationCredentials.userId, integrationCredentials.provider], set: values })
      .returning();
    if (!row) throw new Error("La inserción de credenciales no devolvió filas");

    return {
      result: toStatusDto(args.provider, row, bogotaDate(now.toISOString())),
      entityId: row.id,
      before: existing ? credentialSummary(existing) : null,
    };
  });
}

// Borra las credenciales y archiva las cuentas sincronizadas con su último saldo.
// Archivar (no convertir en manuales) evita que un saldo congelado se mezcle con datos a mano.
export function deleteIntegration(
  db: Db,
  userId: string,
  provider: IntegrationProvider,
  idempotencyKey: string,
  actor: AuditActor,
): Promise<WriteResult<IntegrationDeleteResultDto>> {
  return withUserContext(db, userId, (tx) =>
    idempotentWrite(
      tx,
      { ...actor, userId, toolName: deleteTool(provider), entityType: "integration", idempotencyKey },
      async () => {
        await lockProvider(tx, userId, provider);
        const existing = await findCredentialRow(tx, userId, provider);
        if (!existing) throw new ApiError(404, `No hay credenciales de ${PROVIDER_NAMES[provider]} guardadas`);

        const now = new Date();
        const archived = await tx
          .update(accounts)
          .set({ archivedAt: now, updatedAt: now })
          .where(and(eq(accounts.userId, userId), eq(accounts.syncSource, provider), isNull(accounts.archivedAt)))
          .returning({ id: accounts.id });
        await tx.delete(integrationCredentials).where(eq(integrationCredentials.id, existing.id));

        return {
          result: { provider, archivedAccounts: archived.length },
          entityId: existing.id,
          before: credentialSummary(existing),
        };
      },
    ),
  );
}

// ---------- Probar conexión (sin guardar nada) ----------

export async function previewIntegration(
  db: Db,
  userId: string,
  provider: IntegrationProvider,
  deps: ProviderDeps = {},
): Promise<IntegrationPreviewDto> {
  const row = await withUserContext(db, userId, (tx) => findCredentialRow(tx, userId, provider));
  if (!row) throw new ApiError(422, `Primero guarda las credenciales de ${PROVIDER_NAMES[provider]}`);

  const snapshot = await readProvider(readStored(row, userId), deps);
  // La raíz IBKR no tiene saldo propio: solo se muestra si tiene holdings (como Binance).
  const previewed = snapshot.root.holdings.length > 0 ? [snapshot.root, ...snapshot.accounts] : snapshot.accounts;
  return {
    provider,
    warnings: snapshot.warnings,
    accounts: previewed.map((account) => ({
      name: account.name,
      currency: account.currency,
      ownBalance: account.ownBalance,
      holdings: account.holdings.map((holding) => ({
        assetSymbol: holding.assetSymbol,
        quantity: holding.quantity,
        currency: holding.currency,
        valueLocal: holding.valueLocal,
      })),
    })),
  };
}

// ---------- Sincronizar ----------

// Lee al proveedor y reemplaza los datos de Lino de ese proveedor. Idempotente por clave:
// repetir la misma clave devuelve el resultado guardado sin volver a llamar a la API.
export async function syncIntegration(
  db: Db,
  userId: string,
  provider: IntegrationProvider,
  idempotencyKey: string,
  actor: AuditActor,
  deps: ProviderDeps = {},
): Promise<WriteResult<SyncResultDto>> {
  const ctx: WriteContext = { ...actor, userId, toolName: syncTool(provider), entityType: "integration", idempotencyKey };

  const prior = await withUserContext(db, userId, (tx) => findPriorWrite(tx, userId, idempotencyKey));
  if (prior) return replayWrite<SyncResultDto>(prior, syncTool(provider));

  const row = await withUserContext(db, userId, (tx) => findCredentialRow(tx, userId, provider));
  if (!row) throw new ApiError(422, `Primero guarda las credenciales de ${PROVIDER_NAMES[provider]}`);

  let snapshot: ProviderSnapshot;
  try {
    snapshot = await readProvider(readStored(row, userId), deps);
  } catch (error) {
    await recordSyncFailure(db, userId, row.id, provider, actor, error);
    throw error;
  }

  return withUserContext(db, userId, (tx) =>
    idempotentWrite(tx, ctx, async () => ({
      result: await applySnapshot(tx, userId, provider, snapshot, new Date()),
      entityId: row.id,
      before: null,
    })),
  );
}

// Un candado por usuario y proveedor: sincronizar y borrar no pueden correr a la vez.
// Se libera al terminar la transacción.
async function lockProvider(tx: DbTransaction, userId: string, provider: IntegrationProvider): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`${userId}:${provider}`}))`);
}

// Guarda el fallo en las credenciales y en la bitácora. No lleva clave de idempotencia (ver recordAuditFact).
async function recordSyncFailure(
  db: Db,
  userId: string,
  credentialId: string,
  provider: IntegrationProvider,
  actor: AuditActor,
  error: unknown,
): Promise<void> {
  const message = error instanceof ProviderError ? error.message : "No pudimos sincronizar. Revisa la conexión e intenta de nuevo.";
  // Solo el nombre del error: el mensaje de un error de red podría traer datos sensibles.
  console.error(`Sincronización de ${provider} fallida:`, error instanceof Error ? error.name : "error");

  await withUserContext(db, userId, async (tx) => {
    await tx
      .update(integrationCredentials)
      .set({ status: "error", lastError: message, updatedAt: new Date() })
      .where(and(eq(integrationCredentials.id, credentialId), eq(integrationCredentials.userId, userId)));
    await recordAuditFact(tx, {
      userId,
      actor,
      toolName: syncTool(provider),
      entityType: "integration",
      entityId: credentialId,
      after: { error: message },
    });
  });
}

interface SyncedAccountFields {
  externalRef: string;
  name: string;
  kind: "crypto" | "broker" | "portfolio";
  institution: string;
  currency: CurrencyCode;
  parentId: string | null;
  ownBalance: string;
}

// Crea o actualiza una cuenta sincronizada por (proveedor, referencia externa). Reactiva si estaba archivada.
// Si el usuario renombró la cuenta, el nombre de la sincronización no se aplica.
async function upsertSyncedAccount(tx: DbTransaction, userId: string, provider: IntegrationProvider, fields: SyncedAccountFields, now: Date): Promise<string> {
  const [existing] = await tx
    .select({ id: accounts.id, nameCustom: accounts.nameCustom })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.syncSource, provider), eq(accounts.externalRef, fields.externalRef)))
    .limit(1);

  const values = {
    kind: fields.kind,
    institution: fields.institution,
    currency: fields.currency,
    parentId: fields.parentId,
    ownBalance: toMoney(fields.ownBalance),
    isLiability: false,
    currentDebt: null,
    archivedAt: null,
    updatedAt: now,
  };

  if (existing) {
    const name = existing.nameCustom ? {} : { name: fields.name };
    await tx.update(accounts).set({ ...values, ...name }).where(eq(accounts.id, existing.id));
    return existing.id;
  }
  const [row] = await tx
    .insert(accounts)
    .values({ ...values, name: fields.name, userId, syncSource: provider, externalRef: fields.externalRef })
    .returning({ id: accounts.id });
  if (!row) throw new Error("La inserción de la cuenta sincronizada no devolvió filas");
  return row.id;
}

// Convierte un monto de texto a otra moneda. Null si no hay tasa: el holding queda sin ese valor.
function convertText(amount: string, from: string, to: string, rates: readonly FxRateLookup[], scale: number): string | null {
  try {
    const rate = resolveFxRate(from, to, rates);
    return toFixed(round(mul(dec(amount), dec(rate)), scale), scale);
  } catch (error) {
    if (error instanceof FxRateNotFoundError) return null;
    throw error;
  }
}

function holdingRow(
  userId: string,
  accountId: string,
  provider: IntegrationProvider,
  holding: SyncHoldingInput,
  rates: readonly FxRateLookup[],
  nativeCurrency: NativeCurrency,
  now: Date,
) {
  return {
    userId,
    accountId,
    assetSymbol: holding.assetSymbol,
    quantity: toFixed(dec(holding.quantity), 10),
    priceUsd: holding.priceLocal === null ? null : convertText(holding.priceLocal, holding.currency, "USD", rates, 10),
    valueUsd: holding.valueLocal === null ? null : convertText(holding.valueLocal, holding.currency, "USD", rates, MONEY_SCALE),
    valueNative:
      holding.valueLocal === null ? null : convertText(holding.valueLocal, holding.currency, nativeCurrency, rates, MONEY_SCALE),
    currency: holding.currency,
    source: provider,
    updatedAt: now,
  };
}

// Precios de Binance en la tabla global de precios. Se guardan los que llegan en USD.
async function savePrices(tx: DbTransaction, holdings: readonly SyncHoldingInput[], provider: IntegrationProvider, now: Date): Promise<void> {
  if (provider !== "binance") return;
  for (const holding of holdings) {
    if (holding.priceLocal === null || holding.currency !== "USD") continue;
    const values = {
      assetSymbol: holding.assetSymbol,
      quoteCurrency: "USD",
      price: toFixed(dec(holding.priceLocal), 10),
      source: provider,
      updatedAt: now,
    };
    await tx
      .insert(assetPrices)
      .values(values)
      .onConflictDoUpdate({
        target: [assetPrices.assetSymbol, assetPrices.quoteCurrency],
        set: { price: values.price, source: values.source, updatedAt: now },
      });
  }
}

// Reemplaza los holdings de una cuenta por los que acaba de leer el proveedor.
async function replaceHoldings(
  tx: DbTransaction,
  userId: string,
  accountId: string,
  provider: IntegrationProvider,
  holdings: readonly SyncHoldingInput[],
  rates: readonly FxRateLookup[],
  nativeCurrency: NativeCurrency,
  now: Date,
): Promise<void> {
  await tx.delete(accountHoldings).where(eq(accountHoldings.accountId, accountId));
  if (holdings.length > 0) {
    await tx.insert(accountHoldings).values(holdings.map((holding) => holdingRow(userId, accountId, provider, holding, rates, nativeCurrency, now)));
  }
  await savePrices(tx, holdings, provider, now);
}

// Escribe la foto del proveedor: la raíz con sus holdings, los portafolios hijos y el archivado de lo que ya no llega.
// Cuenta de Lino por cada cuenta del proveedor: Binance escribe una sola; IBKR, una raíz y sus portafolios.
async function applySnapshot(
  tx: DbTransaction,
  userId: string,
  provider: IntegrationProvider,
  snapshot: ProviderSnapshot,
  now: Date,
): Promise<SyncResultDto> {
  await lockProvider(tx, userId, provider);
  // Si se borró la conexión mientras leíamos al proveedor, no volvemos a crear sus cuentas.
  if (!(await findCredentialRow(tx, userId, provider))) {
    throw new ApiError(409, "Borraste la conexión mientras se sincronizaba. Las cuentas no se actualizaron.");
  }

  const today = bogotaDate(now.toISOString());
  const rates = await loadFxRates(tx, today);
  const nativeCurrency = await getNativeCurrency(tx, userId);

  const { root } = snapshot;
  const rootId = await upsertSyncedAccount(
    tx,
    userId,
    provider,
    {
      externalRef: root.externalRef,
      name: root.name,
      kind: root.kind,
      institution: root.institution,
      currency: root.currency,
      parentId: null,
      ownBalance: root.ownBalance,
    },
    now,
  );
  await replaceHoldings(tx, userId, rootId, provider, root.holdings, rates, nativeCurrency, now);

  const present = new Set<string>([root.externalRef]);
  let holdingCount = root.holdings.length;
  for (const account of snapshot.accounts) {
    const accountId = await upsertSyncedAccount(
      tx,
      userId,
      provider,
      {
        externalRef: account.externalRef,
        name: account.name,
        kind: account.kind,
        institution: account.institution,
        currency: account.currency,
        parentId: rootId,
        ownBalance: account.ownBalance,
      },
      now,
    );
    present.add(account.externalRef);
    await replaceHoldings(tx, userId, accountId, provider, account.holdings, rates, nativeCurrency, now);
    holdingCount += account.holdings.length;
  }

  // Archiva lo que el proveedor ya no entrega, incluidas las subcuentas de Binance de versiones previas.
  // Una cuenta que no pudimos leer conserva su último saldo.
  const activeChildren = await tx
    .select({ id: accounts.id, externalRef: accounts.externalRef })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.syncSource, provider), isNull(accounts.archivedAt)));
  const stale = activeChildren.filter(
    (row) => row.id !== rootId && row.externalRef !== null && !present.has(row.externalRef) && !snapshot.unreadRefs.includes(row.externalRef),
  );
  for (const row of stale) {
    await tx.update(accounts).set({ archivedAt: now, ownBalance: "0.0000", updatedAt: now }).where(eq(accounts.id, row.id));
    await tx.delete(accountHoldings).where(eq(accountHoldings.accountId, row.id));
  }

  await tx
    .update(integrationCredentials)
    .set({ lastSyncAt: now, status: "ok", lastError: null, updatedAt: now })
    .where(and(eq(integrationCredentials.userId, userId), eq(integrationCredentials.provider, provider)));

  return {
    provider,
    accounts: 1 + snapshot.accounts.length,
    holdings: holdingCount,
    archivedAccounts: stale.length,
    warnings: snapshot.warnings,
    syncedAt: now.toISOString(),
  };
}

function accountDto(row: typeof accounts.$inferSelect): IntegrationAccountDto {
  return {
    id: row.id,
    externalRef: row.externalRef,
    name: row.name,
    nameCustom: row.nameCustom,
    currency: row.currency,
    ownBalance: row.ownBalance,
  };
}

// Portafolios sincronizados activos (hijos de la raíz). Son los que el usuario puede renombrar.
export async function listSyncedAccounts(db: Db, userId: string, provider: IntegrationProvider): Promise<IntegrationAccountDto[]> {
  const rows = await withUserContext(db, userId, (tx) =>
    tx
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.userId, userId),
          eq(accounts.syncSource, provider),
          isNotNull(accounts.parentId),
          isNull(accounts.archivedAt),
        ),
      ),
  );
  return rows.map(accountDto);
}

// Cambia el nombre visible de un portafolio. El external_ref no cambia y la sincronización no lo sobrescribe.
export function renameSyncedAccount(
  db: Db,
  userId: string,
  provider: IntegrationProvider,
  accountId: string,
  input: RenameIntegrationAccountInput,
  actor: AuditActor,
): Promise<WriteResult<IntegrationAccountDto>> {
  return withUserContext(db, userId, (tx) =>
    idempotentWrite(
      tx,
      { ...actor, userId, toolName: renameTool(provider), entityType: "integration", idempotencyKey: input.idempotencyKey },
      async () => {
        await lockProvider(tx, userId, provider);
        const [row] = await tx
          .select()
          .from(accounts)
          .where(
            and(
              eq(accounts.id, accountId),
              eq(accounts.userId, userId),
              eq(accounts.syncSource, provider),
              isNotNull(accounts.parentId),
              isNull(accounts.archivedAt),
            ),
          )
          .limit(1);
        if (!row) throw new ApiError(404, "No encontramos ese portafolio sincronizado");

        const now = new Date();
        const [updated] = await tx
          .update(accounts)
          .set({ name: input.name, nameCustom: true, updatedAt: now })
          .where(eq(accounts.id, row.id))
          .returning();
        if (!updated) throw new Error("La actualización del portafolio no devolvió filas");

        return {
          result: accountDto(updated),
          entityId: row.id,
          before: { name: row.name, nameCustom: row.nameCustom },
        };
      },
    ),
  );
}

// Holdings de las cuentas activas del usuario, agrupados por cuenta. Para el MCP.
export async function listHoldingsByAccount(tx: DbTransaction, userId: string) {
  const rows = await tx
    .select({ holding: accountHoldings, account: accounts })
    .from(accountHoldings)
    .innerJoin(accounts, eq(accounts.id, accountHoldings.accountId))
    .where(and(eq(accountHoldings.userId, userId), eq(accounts.userId, userId), isNull(accounts.archivedAt)));

  const groups = new Map<string, { id: string; name: string; currency: string; source: string; externalRef: string | null; holdings: HoldingDto[] }>();
  for (const { holding, account } of rows) {
    const group = groups.get(account.id) ?? {
      id: account.id,
      name: account.name,
      currency: account.currency,
      source: account.syncSource,
      externalRef: account.externalRef,
      holdings: [],
    };
    group.holdings.push({
      assetSymbol: holding.assetSymbol,
      quantity: holding.quantity,
      priceUsd: holding.priceUsd,
      valueUsd: holding.valueUsd,
      valueNative: holding.valueNative,
      currency: holding.currency,
      source: holding.source as HoldingDto["source"],
    });
    groups.set(account.id, group);
  }
  return [...groups.values()];
}

// Sincroniza un proveedor para el cron. Un fallo queda en last_error y no detiene al resto.
export async function syncForNightly(db: Db, userId: string, provider: IntegrationProvider, today: string): Promise<"ok" | "skipped" | "failed"> {
  const has = await withUserContext(db, userId, async (tx) => (await findCredentialRow(tx, userId, provider)) !== undefined);
  if (!has) return "skipped";
  try {
    await syncIntegration(db, userId, provider, `cron-${today}-${provider}`, SYSTEM_ACTOR);
    return "ok";
  } catch {
    // El fallo ya quedó en last_error y en la bitácora dentro de syncIntegration.
    return "failed";
  }
}
