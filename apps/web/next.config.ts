import type { NextConfig } from "next";

const securityHeaders = [
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "X-XSS-Protection",
    value: "1; mode=block",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
];

// The AI Calls page embeds the voice bot's test console, which needs the microphone.
// The rule must be on every page, not only /crm/ai-calls: the app changes pages without
// reloading, so the browser keeps the rule of the page that was loaded first (e.g. the
// dashboard), and the bot would be refused the microphone. Only this site ("self") and the
// bot's own origin may ask for it (a frame can only be given a feature its parent has);
// the browser still asks the user before turning the microphone on.
const voiceBotUrl =
  process.env.NEXT_PUBLIC_VOICE_BOT_URL ||
  (process.env.NODE_ENV === "development" ? "http://localhost:8080" : "");
const voiceBotOrigin = voiceBotUrl ? new URL(voiceBotUrl).origin : "";

const nextConfig: NextConfig = {
  output: "standalone",
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      ...(voiceBotOrigin
        ? [
            {
              source: "/:path*",
              headers: [
                {
                  key: "Permissions-Policy",
                  value: `camera=(), microphone=(self "${voiceBotOrigin}"), geolocation=()`,
                },
              ],
            },
          ]
        : []),
    ];
  },
  async redirects() {
    return [
      {
        source: "/dashboard",
        destination: "/workspace",
        permanent: false,
      },
      {
        source: "/sales/leads",
        destination: "/crm/leads",
        permanent: true,
      },
      {
        source: "/sales/proposals",
        destination: "/sales/quotations",
        permanent: true,
      },
      {
        source: "/workspace/sales/leads",
        destination: "/crm/leads",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/api/v1/:path*",
        destination: `${process.env.INTERNAL_API_URL || "http://localhost:4000"}/api/v1/:path*`,
      },
    ];
  },
};

export default nextConfig;
