"use client";

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { UserSettings } from "@lino/contracts";
import { apiRequest, newIdempotencyKey } from "@/lib/api-client";
import { applyThemeToDocument } from "@/lib/theme";

export interface SessionUserView {
  name: string;
  email: string;
  image: string | null;
}

interface SettingsContextValue {
  settings: UserSettings;
  user: SessionUserView;
  // Aplica el cambio al instante y lo confirma con el servidor. Si falla, revierte y lanza el error.
  update: (patch: Partial<UserSettings>) => Promise<void>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({
  initialSettings,
  user,
  children,
}: {
  initialSettings: UserSettings;
  user: SessionUserView;
  children: ReactNode;
}) {
  const [settings, setSettings] = useState(initialSettings);
  const latest = useRef(initialSettings);

  useEffect(() => {
    applyThemeToDocument(settings.theme);
  }, [settings.theme]);

  const update = useCallback(async (patch: Partial<UserSettings>) => {
    const previous = latest.current;
    const optimistic = { ...previous, ...patch };
    latest.current = optimistic;
    setSettings(optimistic);

    try {
      const saved = await apiRequest<UserSettings>("/api/settings", {
        method: "PATCH",
        body: { ...patch, idempotencyKey: newIdempotencyKey() },
      });
      latest.current = saved;
      setSettings(saved);
    } catch (error) {
      latest.current = previous;
      setSettings(previous);
      throw error;
    }
  }, []);

  const value = useMemo(() => ({ settings, user, update }), [settings, user, update]);
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error("useSettings debe usarse dentro de SettingsProvider");
  return value;
}
