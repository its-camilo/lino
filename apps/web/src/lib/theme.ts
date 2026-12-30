import type { Theme } from "@lino/contracts";

export const THEME_COOKIE = "lino-theme";

const THEMES: readonly Theme[] = ["claro", "oscuro", "buckme"];

export function parseTheme(value: string | undefined): Theme {
  return THEMES.find((theme) => theme === value) ?? "claro";
}

// Aplica el tema en el documento y lo guarda en cookie para que el servidor lo use en el primer render.
export function applyThemeToDocument(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  document.cookie = `${THEME_COOKIE}=${theme}; path=/; max-age=31536000; samesite=lax`;
}

export const THEME_LABELS: Record<Theme, string> = {
  claro: "Claro",
  oscuro: "Oscuro",
  buckme: "BuckMe",
};
