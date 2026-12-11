import type { MetadataRoute } from "next";

// "Add to Home Screen" on a phone: opens full screen, like an app.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Reading Room",
    short_name: "Reading Room",
    description: "Ask questions and get cited answers from your own documents.",
    start_url: "/",
    display: "standalone",
    background_color: "#10141C",
    theme_color: "#141926",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
