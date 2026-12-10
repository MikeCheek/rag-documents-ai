import { existsSync } from "node:fs";

// The Docker app reaches a model server on this computer at
// host.docker.internal, which is what Settings stores. Outside Docker
// (npm run dev, the eval scripts) that name doesn't connect, so it's
// swapped for 127.0.0.1 there (not "localhost", which can resolve to the
// IPv6 address while the server listens on IPv4). Only at the point of
// use: the stored setting stays as it is, so saving Settings from a dev
// server doesn't break the Docker app.

const inDocker = existsSync("/.dockerenv");

export function reachableUrl(url: string): string {
  if (inDocker) return url;
  return url.replace(/^(https?:\/\/)host\.docker\.internal(?=[:/]|$)/i, (_, scheme: string) => `${scheme}127.0.0.1`);
}
