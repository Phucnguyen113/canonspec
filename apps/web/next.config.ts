import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  transpilePackages: ["@canonspec/shared"],
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
  // The canonspec CLI package ships a self-contained server (apps/cli/scripts/build-app.mjs).
  // Lists the packages in the browser bundles for the CLI package's licence notices; the maps
  // themselves are not shipped.
  productionBrowserSourceMaps: process.env.CANONSPEC_STANDALONE === '1',
  output: process.env.CANONSPEC_STANDALONE === '1' ? 'standalone' : undefined,
};

const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);
