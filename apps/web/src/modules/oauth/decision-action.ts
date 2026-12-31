"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@lino/db";
import { authBaseUrl } from "@/server/env";
import { resolveConsentDecision } from "@/server/oauth/authorize";
import { publicOrigin } from "@/server/oauth/config";
import { getSessionUser } from "@/server/session";

// Decisión del consentimiento. Next la recibe como POST a /oauth/authorize (el mismo URL de la página).
// La validación de origen, sesión y parámetros vive en resolveConsentDecision.
export async function decideAuthorization(formData: FormData): Promise<void> {
  const requestHeaders = await headers();
  const user = await getSessionUser(requestHeaders);

  const fields = new URLSearchParams();
  for (const [name, value] of formData.entries()) {
    if (typeof value === "string") fields.append(name, value);
  }

  const location = await resolveConsentDecision(getDb(), {
    form: fields,
    origin: publicOrigin(requestHeaders, authBaseUrl()),
    originHeader: requestHeaders.get("origin"),
    user,
  });
  redirect(location);
}
