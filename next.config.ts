import type { NextConfig } from "next";
import { MARKETPLACES, MARKETPLACE_PAGE_ROUTES, marketplaceHref } from "./app/ui/marketplace-navigation";

// Keep old VED bookmarks working, including query parameters and order IDs.
const nextConfig: NextConfig = {
  // Docker: ship the traced server with minimal runtime dependencies.
  output: "standalone",
  experimental: {
    serverActions: { bodySizeLimit: "6mb" },
  },
  async redirects() {
    return [
      { source: "/ved", destination: "/ved/orders", permanent: false },
      { source: "/ved-orders", destination: "/ved/orders", permanent: false },
      { source: "/ved-orders/:id", destination: "/ved/orders/:id", permanent: false },
      ...["orders", "orders/:id", "commercial-offers", "registry", "registry/calculator", "documents", "references"]
        .map(path => ({ source: "/" + path, destination: "/ved/" + path, permanent: false })),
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
