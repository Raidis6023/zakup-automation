import type { NextConfig } from "next";
import { MARKETPLACES, MARKETPLACE_PAGE_ROUTES, marketplaceHref } from "./app/ui/marketplace-navigation";

// Public VED and marketplace URLs are flat. Old bookmarks keep working through
// temporary redirects. Exact rewrites preserve the existing server pages,
// their route metadata, authorization, revalidation and API endpoints.
const nextConfig: NextConfig = {
  // Docker: ship the traced server with minimal runtime dependencies.
  output: "standalone",
  experimental: {
    serverActions: { bodySizeLimit: "6mb" },
  },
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
      ...MARKETPLACE_PAGE_ROUTES.flatMap(({ internalPath, publicPath, legacyPath }) => [
        { source: internalPath, destination: publicPath, permanent: false },
        { source: legacyPath, destination: publicPath, permanent: false },
      ]),
    ];
  },
  async rewrites() {
    return MARKETPLACE_PAGE_ROUTES.map(({ internalPath, publicPath }) => ({ source: publicPath, destination: internalPath }));
  },
};

export default nextConfig;
