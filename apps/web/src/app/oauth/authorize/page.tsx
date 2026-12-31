import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@lino/db";
import { ConsentScreen, OAuthErrorScreen } from "@/modules/oauth/consent-screen";
import { authBaseUrl } from "@/server/env";
import { resolveAuthorizePage } from "@/server/oauth/authorize";
import { publicOrigin } from "@/server/oauth/config";
import { getSessionUser } from "@/server/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Autorizar aplicación" };

type SearchParams = Record<string, string | string[] | undefined>;

function toSearchParams(input: SearchParams): URLSearchParams {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(input)) {
    if (typeof value === "string") query.append(name, value);
    else if (Array.isArray(value)) value.forEach((item) => query.append(name, item));
  }
  return query;
}

// GET /oauth/authorize. Valida la solicitud, pide sesión y muestra el consentimiento.
// El envío del consentimiento (POST) lo atiende decideAuthorization en el mismo URL.
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const requestHeaders = await headers();
  const origin = publicOrigin(requestHeaders, authBaseUrl());
  const user = await getSessionUser(requestHeaders);

  const result = await resolveAuthorizePage(getDb(), {
    query: toSearchParams(await searchParams),
    origin,
    user,
  });

  if (result.kind === "redirect") redirect(result.location);
  if (result.kind === "error") return <OAuthErrorScreen message={result.message} />;
  return <ConsentScreen view={result.view} />;
}
