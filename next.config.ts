import type { NextConfig } from "next";

const isStaticExport = process.env.STATIC_EXPORT === "1";

const nextConfig: NextConfig = isStaticExport
  ? {
      output: "export",
      trailingSlash: true,
      images: { unoptimized: true },
      basePath: process.env.NEXT_PUBLIC_BASE_PATH || "",
      assetPrefix: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
    }
  : {
      async rewrites() {
        return [
          {
            source: "/v1/:path*",
            destination: "/api/v1/:path*",
          },
        ];
      },
    };

export default nextConfig;
