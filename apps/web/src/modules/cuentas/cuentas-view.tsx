"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Account, Transaction } from "@lino/contracts";
import { isCreditKind, withoutCreditNodes } from "@lino/core";
import { apiRequest, errorText, newIdempotencyKey } from "@/lib/api-client";
import type { AccountsResponse } from "@/lib/dto";
import { bogotaDay, formatDateOnly } from "@/lib/format";
import { TYPE_LABELS } from "@/lib/labels";
import { Money } from "@/shell/money";
import { AccountForm } from "./account-form";
import { type AccountOrderControls, AccountTree, moveButtonId } from "./account-tree";
import { CreditsSection } from "./credits-section";
import { TransactionForm } from "./transaction-form";
import { canMoveInSection, planSectionMove } from "./section-order";

type ModalState = { kind: "account"; account: Account | null } | { kind: "movement" } | null;
type OrderSection = "activos" | "creditos";

export function CuentasView() {
  const [data, setData] = useState<AccountsResponse | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [modal, setModal] = useState<ModalState>(null);
  // Cada sección tiene su propio modo orden. Subir y Bajar solo mueven cuentas de esa sección.
  const [ordering, setOrdering] = useState<Record<OrderSection, boolean>>({ activos: false, creditos: false });
  const [orderPending, setOrderPending] = useState(false);
  const [orderError, setOrderError] = useState<{ section: OrderSection; message: string } | null>(null);
  // Evita dos reordenaciones a la vez. Un ref, no estado, para que el segundo clic se vea al instante.
  const orderInFlight = useRef(false);
  // Cuenta movida, para devolver el foco a su botón después de recargar.
  const focusAfterMove = useRef<{ id: string; direction: -1 | 1 } | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([apiRequest<AccountsResponse>("/api/accounts"), apiRequest<Transaction[]>("/api/transactions?limit=30")])
      .then(([accountsResponse, transactionsResponse]) => {
        if (cancelled) return;
        setData(accountsResponse);
        setTransactions(transactionsResponse);
        setError(null);
        setOrderPending(false);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(errorText(err));
          setOrderPending(false);
          focusAfterMove.current = null;
        }
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  // Tras recargar, el foco vuelve a la cuenta movida. Si ya está en el borde, cae en el otro botón.
  useEffect(() => {
    const hint = focusAfterMove.current;
    if (!hint || !data) return;
    focusAfterMove.current = null;
    const button = (direction: -1 | 1) => document.getElementById(moveButtonId(hint.id, direction)) as HTMLButtonElement | null;
    const target = button(hint.direction);
    const next = target && !target.disabled ? target : button(hint.direction < 0 ? 1 : -1);
    next?.focus();
  }, [data]);

  // Las reordenaciones usan la lista completa del nivel. planSectionMove cambia solo las posiciones de la sección.
  const moveAccount = useCallback(
    async (section: OrderSection, id: string, direction: -1 | 1) => {
      if (!data || orderInFlight.current) return;
      const plan = planSectionMove(data.accounts, id, direction);
      if (!plan) return;

      orderInFlight.current = true;
      setOrderPending(true);
      setOrderError(null);
      focusAfterMove.current = { id, direction };
      try {
        await apiRequest("/api/accounts/reorder", {
          method: "POST",
          body: { ...plan, idempotencyKey: newIdempotencyKey() },
        });
      } catch (err) {
        focusAfterMove.current = null;
        setOrderError({ section, message: errorText(err) });
      } finally {
        orderInFlight.current = false;
        // Recarga siempre: tras un error, la pantalla vuelve a mostrar el orden real.
        setVersion((v) => v + 1);
      }
    },
    [data],
  );

  const reload = useCallback(() => {
    setModal(null);
    setVersion((v) => v + 1);
  }, []);
  const close = useCallback(() => setModal(null), []);

  const openAccount = useCallback(
    (id: string) => {
      const account = data?.accounts.find((a) => a.id === id) ?? null;
      setModal({ kind: "account", account });
    },
    [data],
  );

  // Árbol de activos: sin créditos. Sus subcuentas suben a la posición del crédito y los subtotales no cuentan la deuda.
  const assetRoots = useMemo(() => (data ? withoutCreditNodes(data.roots) : []), [data]);

  if (!data) {
    return (
      <div className="card">
        {error ? <p className="error-text">{error}</p> : <p className="muted">Cargando tus cuentas…</p>}
      </div>
    );
  }

  const cur = data.nativeCurrency;
  const nameOf = (id: string | null) => (id ? (data.accounts.find((a) => a.id === id)?.name ?? "Cuenta archivada") : null);
  const assetCount = data.accounts.filter((account) => !isCreditKind(account.kind)).length;
  const creditCount = data.credits.products.length;

  const assetOrder: AccountOrderControls | undefined = ordering.activos
    ? {
        pending: orderPending,
        canMove: (id, direction) => canMoveInSection(data.accounts, id, direction),
        onMove: (id, direction) => void moveAccount("activos", id, direction),
      }
    : undefined;
  const creditOrder: AccountOrderControls | undefined = ordering.creditos
    ? {
        pending: orderPending,
        canMove: (id, direction) => canMoveInSection(data.accounts, id, direction),
        onMove: (id, direction) => void moveAccount("creditos", id, direction),
      }
    : undefined;

  const toggleOrdering = (section: OrderSection) => {
    setOrdering((current) => ({ ...current, [section]: !current[section] }));
    setOrderError(null);
  };

  const orderErrorFor = (section: OrderSection) =>
    orderError?.section === section ? (
      <p className="error-text" role="alert">
        {orderError.message}
      </p>
    ) : null;

  return (
    <>
      <header className="page-header">
        <h1>Cuentas</h1>
        <div className="row">
          <button type="button" className="btn" onClick={() => setModal({ kind: "account", account: null })}>
            Nueva cuenta
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setModal({ kind: "movement" })} disabled={data.accounts.length === 0}>
            Registrar movimiento
          </button>
        </div>
      </header>

      <section className="grid-cards" aria-label="Totales">
        <div className="card">
          <p className="stat-label">Saldo bruto</p>
          <p className="stat-value">
            <Money value={data.summary.grossBalance} currency={cur} />
          </p>
        </div>
        <div className="card">
          <p className="stat-label">Deudas</p>
          <p className="stat-value">
            <Money value={data.summary.totalDebt} currency={cur} />
          </p>
        </div>
        <div className="card">
          <p className="stat-label">Patrimonio neto</p>
          <p className="stat-value">
            <Money value={data.summary.netWorth} currency={cur} />
          </p>
        </div>
      </section>

      {error && <p className="error-text">{error}</p>}

      <section className="card" aria-label="Árbol de cuentas">
        <div className="section-head">
          <p className="card-title">Cuentas de activos · valores en {cur}</p>
          <button
            type="button"
            className="btn btn-small"
            aria-label={ordering.activos ? "Listo, ordenar cuentas de activos" : "Ordenar cuentas de activos"}
            aria-expanded={ordering.activos}
            onClick={() => toggleOrdering("activos")}
            disabled={assetCount < 2 && !ordering.activos}
          >
            {ordering.activos ? "Listo" : "Ordenar"}
          </button>
        </div>
        {ordering.activos && (
          <p className="muted">
            Usa Subir y Bajar para cambiar el orden entre cuentas del mismo nivel. Las cuentas sincronizadas también se pueden mover.
          </p>
        )}
        {orderErrorFor("activos")}
        {assetRoots.length === 0 ? (
          <p className="empty">
            {creditCount > 0
              ? "Aún no tienes cuentas de activos. Tus tarjetas y créditos están en la sección Créditos."
              : "Aún no tienes cuentas. Empieza por una, por ejemplo tu billetera digital o tu banco, y agrega después sus cajitas o CDT."}
          </p>
        ) : (
          <AccountTree nodes={assetRoots} nativeCurrency={cur} onSelect={openAccount} order={assetOrder} />
        )}
      </section>

      <section className="card" aria-label="Créditos">
        <div className="section-head">
          <p className="card-title">Créditos · tarjetas y préstamos</p>
          <button
            type="button"
            className="btn btn-small"
            aria-label={ordering.creditos ? "Listo, ordenar créditos" : "Ordenar créditos"}
            aria-expanded={ordering.creditos}
            onClick={() => toggleOrdering("creditos")}
            disabled={creditCount < 2 && !ordering.creditos}
          >
            {ordering.creditos ? "Listo" : "Ordenar"}
          </button>
        </div>
        {ordering.creditos && (
          <p className="muted">Usa Subir y Bajar para cambiar el orden entre créditos del mismo nivel.</p>
        )}
        {orderErrorFor("creditos")}
        <CreditsSection credits={data.credits} accounts={data.accounts} nativeCurrency={cur} onSelect={openAccount} order={creditOrder} />
      </section>

      <section className="card" aria-label="Movimientos recientes">
        <p className="card-title">Movimientos recientes</p>
        {transactions.length === 0 ? (
          <p className="empty">Todavía no hay movimientos.</p>
        ) : (
          <ul className="list-rows">
            {transactions.map((txn) => {
              const from = nameOf(txn.fromAccountId);
              const to = nameOf(txn.toAccountId);
              const route = [from, to].filter(Boolean).join(" → ");
              const signed = txn.type === "expense" || txn.type === "fee";
              const positive = txn.type === "income" || txn.type === "yield";
              return (
                <li key={txn.id}>
                  <div>
                    <span>{txn.description ?? TYPE_LABELS[txn.type]}</span>
                    <small>
                      {formatDateOnly(bogotaDay(txn.occurredAt))} · {TYPE_LABELS[txn.type]}
                      {route ? ` · ${route}` : ""}
                    </small>
                  </div>
                  <span style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    <Money
                      value={signed ? `-${txn.amount}` : txn.amount}
                      currency={txn.currency}
                      signed={positive}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {modal?.kind === "account" && (
        <AccountForm
          accounts={data.accounts}
          nativeCurrency={cur}
          editing={modal.account}
          onClose={close}
          onSaved={reload}
        />
      )}
      {modal?.kind === "movement" && <TransactionForm accounts={data.accounts} onClose={close} onSaved={reload} />}
    </>
  );
}
