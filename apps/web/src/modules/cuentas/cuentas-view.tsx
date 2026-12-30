"use client";

import { useCallback, useEffect, useState } from "react";
import type { Account, Transaction } from "@lino/contracts";
import { apiRequest, errorText } from "@/lib/api-client";
import type { AccountsResponse } from "@/lib/dto";
import { bogotaDay, formatDateOnly } from "@/lib/format";
import { TYPE_LABELS } from "@/lib/labels";
import { Money } from "@/shell/money";
import { AccountForm } from "./account-form";
import { AccountTree } from "./account-tree";
import { TransactionForm } from "./transaction-form";

type ModalState = { kind: "account"; account: Account | null } | { kind: "movement" } | null;

export function CuentasView() {
  const [data, setData] = useState<AccountsResponse | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [modal, setModal] = useState<ModalState>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([apiRequest<AccountsResponse>("/api/accounts"), apiRequest<Transaction[]>("/api/transactions?limit=30")])
      .then(([accountsResponse, transactionsResponse]) => {
        if (cancelled) return;
        setData(accountsResponse);
        setTransactions(transactionsResponse);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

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
        {data.roots.length === 0 ? (
          <p className="empty">
            Aún no tienes cuentas. Empieza por una, por ejemplo tu billetera digital o tu banco, y agrega después sus cajitas o CDT.
          </p>
        ) : (
          <AccountTree nodes={data.roots} nativeCurrency={cur} onSelect={openAccount} />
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
