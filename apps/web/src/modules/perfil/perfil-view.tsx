"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { PendingWriteDto, TaxPendingItem } from "@lino/contracts";
import { errorText, listPendingWrites, listTaxPendings } from "@/lib/api-client";
import { Avatar } from "@/shell/app-shell";
import { useSettings } from "@/shell/settings-context";
import { AjustesSection } from "./ajustes-section";
import { BitacoraSection } from "./bitacora-section";
import { IntegracionesSection } from "./integraciones-section";
import { PendientesSection } from "./pendientes-section";

type TabId = "ajustes" | "pendientes" | "integraciones" | "bitacora";

const TABS: { id: TabId; label: string }[] = [
  { id: "ajustes", label: "Ajustes" },
  { id: "pendientes", label: "Pendientes" },
  { id: "integraciones", label: "Integraciones" },
  { id: "bitacora", label: "Bitácora" },
];

export function PerfilView({
  integrationsEnabled,
  rentaEnabled,
}: {
  integrationsEnabled: boolean;
  rentaEnabled: boolean;
}) {
  const { settings, user } = useSettings();
  const [tab, setTab] = useState<TabId>("ajustes");
  // Las propuestas se cargan aquí para que el contador de Pendientes aparezca sin abrir la pestaña.
  const [writes, setWrites] = useState<PendingWriteDto[] | null>(null);
  const [writesError, setWritesError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  // Pendientes de Renta abiertos, en todos los años. Solo se piden si el módulo está activo.
  const [taxItems, setTaxItems] = useState<TaxPendingItem[] | null>(null);
  const [taxError, setTaxError] = useState<string | null>(null);
  const [taxVersion, setTaxVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    listPendingWrites()
      .then((data) => {
        if (!cancelled) {
          setWrites(data);
          setWritesError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setWritesError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  useEffect(() => {
    if (!rentaEnabled) return;
    let cancelled = false;
    listTaxPendings()
      .then((data) => {
        if (!cancelled) {
          setTaxItems(data.items);
          setTaxError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setTaxError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [rentaEnabled, taxVersion]);

  const refreshWrites = useCallback(() => setVersion((v) => v + 1), []);
  const refreshTax = useCallback(() => setTaxVersion((v) => v + 1), []);

  const openWrites = writes?.filter((write) => write.status === "pending").length ?? 0;
  const openCount = openWrites + (taxItems?.length ?? 0);
  const avatarSrc = settings.avatarUrl ?? user.image;

  return (
    <>
      <header className="page-header">
        <h1>Perfil y ajustes</h1>
      </header>

      <section className="card row" aria-label="Datos de la cuenta">
        <Avatar src={avatarSrc} name={settings.displayName ?? user.name} size={56} />
        <div style={{ minWidth: 0 }}>
          <p style={{ fontWeight: 650, fontSize: 17 }}>{settings.displayName ?? user.name}</p>
          <p className="muted" style={{ overflowWrap: "anywhere" }}>
            {user.email}
          </p>
        </div>
      </section>

      {rentaEnabled ? (
        <Link href="/renta" className="card renta-entry" aria-label="Declaración de renta">
          <span className="card-title" style={{ margin: 0 }}>
            Declaración de renta
          </span>
          <span className="muted">Borrador 210, exógena propia y pendientes del año.</span>
        </Link>
      ) : null}

      <div className="tabs" role="tablist" aria-label="Secciones de Perfil">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`tab-${item.id}`}
            aria-selected={tab === item.id}
            aria-controls={`panel-${item.id}`}
            className="tab"
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.id === "pendientes" && openCount > 0 && (
              <span className="count-pill" aria-label={`${openCount} pendientes por revisar`}>
                {openCount}
              </span>
            )}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="tab-panel">
        {tab === "ajustes" && <AjustesSection />}
        {tab === "pendientes" && (
          <PendientesSection
            writes={writes}
            error={writesError}
            onChanged={refreshWrites}
            taxItems={rentaEnabled ? taxItems : null}
            taxError={rentaEnabled ? taxError : null}
            onTaxChanged={refreshTax}
          />
        )}
        {tab === "integraciones" && <IntegracionesSection integrationsEnabled={integrationsEnabled} />}
        {tab === "bitacora" && <BitacoraSection />}
      </div>
    </>
  );
}
