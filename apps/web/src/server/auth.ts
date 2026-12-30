import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { eq } from "drizzle-orm";
import { authAccounts, getDb, sessions, userSettings, users, verifications, withUserContext } from "@lino/db";
import { authBaseUrl, requireEnv, env } from "./env";
import { isEmailAllowed, parseAllowedEmails } from "./allowlist";

const FORBIDDEN_MESSAGE = "Este correo no tiene acceso a Lino";

function buildAuth() {
  const db = getDb();
  const allowed = parseAllowedEmails(env("AUTH_ALLOWED_EMAILS"));

  return betterAuth({
    appName: "Lino",
    baseURL: authBaseUrl(),
    secret: requireEnv("BETTER_AUTH_SECRET"),
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user: users, session: sessions, account: authAccounts, verification: verifications },
    }),
    socialProviders: {
      google: {
        clientId: requireEnv("GOOGLE_CLIENT_ID"),
        clientSecret: requireEnv("GOOGLE_CLIENT_SECRET"),
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!isEmailAllowed(user.email, allowed)) {
              throw new APIError("FORBIDDEN", { message: FORBIDDEN_MESSAGE });
            }
          },
          after: async (user) => {
            // Ajustes por defecto: COP y tema claro. RLS exige fijar el usuario.
            await withUserContext(db, user.id, (tx) =>
              tx
                .insert(userSettings)
                .values({
                  userId: user.id,
                  displayName: user.name,
                  avatarUrl: user.image ?? null,
                  nativeCurrency: "COP",
                  theme: "claro",
                })
                .onConflictDoNothing(),
            );
          },
        },
      },
      session: {
        create: {
          // Revalida la lista en cada sesión: si el correo se quitó de la lista, no entra.
          before: async (session) => {
            const [row] = await db
              .select({ email: users.email })
              .from(users)
              .where(eq(users.id, session.userId))
              .limit(1);
            if (row && !isEmailAllowed(row.email, allowed)) {
              throw new APIError("FORBIDDEN", { message: FORBIDDEN_MESSAGE });
            }
          },
        },
      },
    },
  });
}

type Auth = ReturnType<typeof buildAuth>;

let instance: Auth | undefined;

// Se crea al primer uso para que `next build` no necesite DATABASE_URL ni credenciales.
export function getAuth(): Auth {
  instance ??= buildAuth();
  return instance;
}
