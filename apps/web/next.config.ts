import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Los paquetes del monorepo se exportan como TypeScript fuente.
  transpilePackages: ["@lino/contracts", "@lino/core", "@lino/db"],
  // pg usa módulos nativos de Node; que Next no lo empaquete.
  serverExternalPackages: ["pg"],
  images: {
    // Avatares de Google.
    remotePatterns: [{ protocol: "https", hostname: "*.googleusercontent.com" }],
  },
  poweredByHeader: false,
  // Descubrimiento OAuth (RFC 9728 y 8414). Las carpetas que empiezan por punto no se enrutan
  // de forma fiable en App Router, así que la ruta pública se reescribe a /api/well-known/*.
  async rewrites() {
    return [
      {
        source: "/.well-known/oauth-protected-resource",
        destination: "/api/well-known/oauth-protected-resource",
      },
      {
        source: "/.well-known/oauth-protected-resource/api/mcp",
        destination: "/api/well-known/oauth-protected-resource",
      },
      {
        source: "/.well-known/oauth-authorization-server",
        destination: "/api/well-known/oauth-authorization-server",
      },
      {
        source: "/.well-known/openid-configuration",
        destination: "/api/well-known/openid-configuration",
      },
    ];
  },
};

export default nextConfig;
