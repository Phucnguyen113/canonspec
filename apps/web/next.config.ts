import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  transpilePackages: ["@screen-spec/shared"],
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
  // The screen-spec CLI package ships a self-contained server (apps/cli/scripts/build-app.mjs).
  output: process.env.SCREEN_SPEC_STANDALONE === '1' ? 'standalone' : undefined,
};

const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);
