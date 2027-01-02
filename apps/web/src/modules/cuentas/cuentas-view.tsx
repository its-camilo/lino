"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Account, Transaction } from "@lino/contracts";
import { apiRequest, errorText, newIdempotencyKey } from "@/lib/api-client";
import type { AccountsResponse } from "@/lib/dto";
import { bogotaDay, formatDateOnly } from "@/lib/format";
import { TYPE_LABELS } from "@/lib/labels";
import { Money } from "@/shell/money";
import { AccountForm } from "./account-form";
import { AccountTree, moveButtonId } from "./account-tree";
import { TransactionForm } from "./transaction-form";

type ModalState = { kind: "account"; account: Account | null } | { kind: "movement" } | null;

export function CuentasView() {
  const [data, setData] = useState<AccountsResponse | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [modal, setModal] = useState<ModalState>(null);
  // Modo orden: muestra Subir y Bajar por cuenta.
  const [ordering, setOrdering] = useState(false);
  const [orderPending, setOrderPending] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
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

  // Pone la cuenta en su nueva posición entre sus hermanas y guarda el nivel completo.
  const moveAccount = useCallback(async (parentId: string | null, siblingIds: string[], id: string, direction: -1 | 1) => {
    const index = siblingIds.indexOf(id);
    const target = index + direction;
    if (orderInFlight.current || index < 0 || target < 0 || target >= siblingIds.length) return;

    const accountIds = siblingIds.slice();
    accountIds.splice(index, 1);
    accountIds.splice(target, 0, id);

    orderInFlight.current = true;
    setOrderPending(true);
    setOrderError(null);
    focusAfterMove.current = { id, direction };
    try {
      await apiRequest("/api/accounts/reorder", {
        method: "POST",
        body: { parentId, accountIds, idempotencyKey: newIdempotencyKey() },
      });
    } catch (err) {
      focusAfterMove.current = null;
      setOrderError(errorText(err));
    } finally {
      orderInFlight.current = false;
      // Recarga siempre: tras un error, la pantalla vuelve a mostrar el orden real.
      setVersion((v) => v + 1);
    }
  }, []);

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

  if (!data) {
    return (
      <div className="card">
        {error ? <p className="error-text">{error}</p> : <p className="muted">Cargando tus cuentas…</p>}
      </div>
    );
  }

  const cur = data.nativeCurrency;
  const nameOf = (id: string | null) => (id ? (data.accounts.find((a) => a.id === id)?.name ?? "Cuenta archivada") : null);

  return (
    <>
      <header className="page-header">
        <h1>Cuentas</h1>
        <div className="row">
          <button
            type="button"
            className="btn"
            onClick={() => {
              setOrdering((on) => !on);
              setOrderError(null);
            }}
            disabled={data.accounts.length < 2 && !ordering}
          >
            {ordering ? "Listo" : "Ordenar"}
          </button>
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
        <p className="card-title">Árbol · valores en {cur}</p>
        {ordering && (
          <p className="muted">
            Usa Subir y Bajar para cambiar el orden entre cuentas del mismo nivel. Las cuentas sincronizadas también se pueden mover.
          </p>
        )}
        {orderError && (
          <p className="error-text" role="alert">
            {orderError}
          </p>
        )}
        {data.roots.length === 0 ? (
          <p className="empty">
            Aún no tienes cuentas. Empieza por una, por ejemplo tu billetera digital o tu banco, y agrega después sus cajitas o CDT.
          </p>
        ) : (
          <AccountTree
            nodes={data.roots}
            nativeCurrency={cur}
            onSelect={openAccount}
            order={ordering ? { pending: orderPending, onMove: moveAccount } : undefined}
          />
        )}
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
