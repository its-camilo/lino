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
};

export default nextConfig;
