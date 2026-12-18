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
    // "Share → Reading Room" on Android adds files and links to the Shelf (app/share/route.ts).
    // Next.js's type predates the Web Share Target spec used here.
    share_target: {
      action: "/share",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [
          {
            name: "files",
            accept: [
              "application/pdf",
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
              "text/plain",
              "text/markdown",
              "text/csv",
              "image/png",
              "image/jpeg",
              "image/webp",
              ".pdf",
              ".docx",
              ".txt",
              ".md",
              ".csv",
              ".xlsx",
            ],
          },
        ],
      },
    } as unknown as MetadataRoute.Manifest["share_target"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
