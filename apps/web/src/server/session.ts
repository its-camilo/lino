import { getAuth } from "./auth";
import { isAuthConfigured } from "./env";

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  image: string | null;
}

// Devuelve el usuario de la sesión o null. Sin auth configurado, no hay sesión.
export async function getSessionUser(requestHeaders: Headers): Promise<SessionUser | null> {
  if (!isAuthConfigured()) return null;

  const result = await getAuth().api.getSession({ headers: requestHeaders });
  if (!result) return null;

  const { user } = result;
  return { id: user.id, email: user.email, name: user.name, image: user.image ?? null };
}
