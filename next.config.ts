import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // e138: das Entwicklungssymbol überdeckte Inhalte in Aufnahmen und auf dem Handy
  devIndicators: false,
  serverExternalPackages: ["@prisma/client", "@prisma/adapter-pg", "pg", "unpdf", "mammoth", "exceljs"],
  // e65: Adressen passend zu den Menünamen (die bisherigen Adressen bleiben gültig)
  // e138: die Chance heißt überall „Chance“ – alte Verweise (Mails, Lesezeichen) auf /bedarfe führen weiter
  async redirects() {
    return [
      { source: "/bedarfe/:path*", destination: "/chancen/:path*", permanent: true },
      { source: "/vorgaenge/:path*", destination: "/aufgaben/:path*", permanent: true },
      { source: "/auftragseingang", destination: "/angebot-bestellung", permanent: true },
      { source: "/auftragseingang/:path*", destination: "/angebot-bestellung/:path*", permanent: true },
    ];
  },
  async rewrites() {
    return [
      { source: "/sales-ops", destination: "/vertragsbuero" },
      { source: "/kundenverantwortliche", destination: "/meine-principals" },
      { source: "/kundenverantwortliche/:id", destination: "/meine-principals/:id" },
    ];
  },
  experimental: {
    // Dokumentenupload über Server-Aktionen: Grenze über MAX_UPLOAD_MB (Standard 25) plus Multipart-Zuschlag
    serverActions: { bodySizeLimit: `${Number(process.env.MAX_UPLOAD_MB ?? 25) + 1}mb` },
  },
};

export default nextConfig;
