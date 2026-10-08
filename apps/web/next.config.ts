import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  transpilePackages: ["@screen-spec/shared"],
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
};

const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);
