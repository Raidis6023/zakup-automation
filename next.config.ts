import type { NextConfig } from "next";
import { MARKETPLACES, MARKETPLACE_LEGACY_ROUTES, marketplaceHref } from "./app/ui/marketplace-navigation";

// VED keeps its flat URLs. Marketplace page URLs use readable platform names.
// Temporary redirects preserve bookmarks from the short-lived numeric scheme.
const nextConfig: NextConfig = {
  // Docker: ship the traced server with minimal runtime dependencies.
  output: "standalone",
  async redirects() {
    return [
      { source: "/ved", destination: "/orders", permanent: false },
      { source: "/ved/commercial-offers", destination: "/commercial-offers", permanent: false },
      { source: "/ved/registry", destination: "/registry", permanent: false },
      { source: "/ved/registry/calculator", destination: "/registry/calculator", permanent: false },
      { source: "/ved/documents", destination: "/documents", permanent: false },
      { source: "/ved/references", destination: "/references", permanent: false },
      { source: "/ved-orders", destination: "/orders", permanent: false },
      { source: "/ved-orders/:id", destination: "/orders/:id", permanent: false },
      ...MARKETPLACES.map(({ slug }) => ({ source: "/" + slug, destination: marketplaceHref(slug, "sales"), permanent: false })),
      ...MARKETPLACE_LEGACY_ROUTES.map(({ legacyPath, canonicalPath }) => ({ source: legacyPath, destination: canonicalPath, permanent: false })),
    ];
  },
};

export default nextConfig;
