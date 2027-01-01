"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { ChartIcon, ChatIcon, EyeIcon, HomeIcon, WalletIcon } from "./icons";
import { LinoLogo } from "./logo";
import { useSettings } from "./settings-context";

interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
}

export function AppShell({
  showAnalisis,
  showAsistente,
  children,
}: {
  showAnalisis: boolean;
  showAsistente: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname();

  // Solo aparecen módulos activos. Sin pantallas vacías ni enlaces deshabilitados.
  const items: NavItem[] = [
    { href: "/", label: "Inicio", icon: <HomeIcon /> },
    { href: "/cuentas", label: "Cuentas", icon: <WalletIcon /> },
    ...(showAnalisis ? [{ href: "/analisis", label: "Análisis", icon: <ChartIcon /> }] : []),
  ];

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname.startsWith(href));

  return (
    <div className="app-frame">
      <aside className="sidebar" aria-label="Navegación principal">
        <Link href="/" className="brand">
          <LinoLogo size={30} />
          <span>Lino</span>
        </Link>
        <nav className="side-nav">
          {items.map((item) => (
            <Link key={item.href} href={item.href} className="side-link" aria-current={isActive(item.href) ? "page" : undefined}>
              {item.icon}
              <span>{item.label}</span>
            </Link>
          ))}
        </nav>
      </aside>

      <div className="app-main">
        <Topbar showAsistente={showAsistente} />
        <main className="content">{children}</main>
      </div>

      <nav className="bottom-nav" aria-label="Navegación principal">
        {items.map((item) => (
          <Link key={item.href} href={item.href} className="bottom-link" aria-current={isActive(item.href) ? "page" : undefined}>
            {item.icon}
            <span>{item.label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}

function Topbar({ showAsistente }: { showAsistente: boolean }) {
  const pathname = usePathname();
  const { settings, user, update } = useSettings();
  const avatarUrl = settings.avatarUrl ?? user.image;
  const name = settings.displayName ?? user.name;

  const toggleHide = () => {
    // Si falla el guardado, update revierte el estado. El ojo vuelve a su valor anterior.
    update({ hideBalances: !settings.hideBalances }).catch(() => undefined);
  };

  return (
    <header className="topbar">
      <Link href="/perfil" className="avatar-button" aria-label={`Perfil de ${name}`}>
        <Avatar src={avatarUrl} name={name} size={36} />
      </Link>
      <div className="topbar-actions">
        {showAsistente ? (
          <Link
            href="/asistente"
            className="btn-icon"
            aria-label="Asistente"
            title="Asistente"
            aria-current={pathname === "/asistente" ? "page" : undefined}
          >
            <ChatIcon />
          </Link>
        ) : null}
        <button
          type="button"
          className="btn-icon"
          onClick={toggleHide}
          aria-label={settings.hideBalances ? "Mostrar saldos" : "Ocultar saldos"}
          aria-pressed={settings.hideBalances}
          title={settings.hideBalances ? "Mostrar saldos" : "Ocultar saldos"}
        >
          <EyeIcon off={settings.hideBalances} />
        </button>
      </div>
    </header>
  );
}

export function Avatar({ src, name, size }: { src: string | null; name: string; size: number }) {
  if (src) {
    return (
      <Image src={src} alt="" width={size} height={size} className="avatar" unoptimized referrerPolicy="no-referrer" />
    );
  }
  const initial = name.trim().charAt(0).toUpperCase() || "L";
  return (
    <span className="avatar avatar-initial" style={{ width: size, height: size }} aria-hidden="true">
      {initial}
    </span>
  );
}
