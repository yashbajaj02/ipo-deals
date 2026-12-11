import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // The managed build environment drops stdout from nested `tsc` processes.
  // The in-process compiler API avoids Next.js `--showConfig` parsing failures.
  experimental: {
    useTypeScriptCli: false,
  },
};

export default nextConfig;
