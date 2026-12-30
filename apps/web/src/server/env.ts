// Lectura de variables de entorno. Nunca se registran sus valores.

export function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

export function requireEnv(name: string): string {
  const value = env(name);
  if (!value) throw new Error(`Falta la variable de entorno ${name}`);
  return value;
}

// Auth necesita base de datos, secreto y credenciales de Google. Sin ellas, la app
// muestra el login pero no puede iniciar sesión.
export function isAuthConfigured(): boolean {
  return Boolean(
    env("DATABASE_URL") && env("BETTER_AUTH_SECRET") && env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET"),
  );
}

export function authBaseUrl(): string {
  return env("BETTER_AUTH_URL") ?? env("NEXT_PUBLIC_APP_URL") ?? "http://localhost:3000";
}
