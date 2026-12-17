import dns from "node:dns";
import net from "node:net";

export class UnsafeUrlError extends Error {}

// Resolved-address check, not a hostname string check -- so
// "sneaky.example.com" that resolves to 127.0.0.1 or an internal Docker
// hostname's IP is still caught. Ranges: loopback, RFC1918 private,
// link-local (incl. the 169.254.169.254 cloud-metadata endpoint used by
// AWS/GCP/Azure), CGNAT, and other reserved/multicast blocks.
const PRIVATE_IPV4_RANGES: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function ipv4ToLong(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

function isPrivateIpv4(ip: string): boolean {
  const addr = ipv4ToLong(ip);
  return PRIVATE_IPV4_RANGES.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (addr & mask) === (ipv4ToLong(base) & mask);
  });
}

function isPrivateIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === "::1" || normalized === "::") return true;
  if (normalized.startsWith("fe80:") || normalized.startsWith("fec0:")) return true; // link-local
  if (/^f[cd][0-9a-f]{2}:/.test(normalized)) return true; // unique local, fc00::/7
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  return false;
}

function isPrivateAddress(address: string, family: number): boolean {
  return family === 4 ? isPrivateIpv4(address) : isPrivateIpv6(address);
}

/** Validates a user-supplied URL is safe for this backend to fetch
 *  server-side: http(s) only, and every address its host resolves to is
 *  outside the loopback/private/link-local ranges above -- blocks SSRF
 *  into the docker network (pgdb, the api/mcp services themselves),
 *  localhost, or a cloud metadata endpoint via a bank/MF data source's
 *  source_uri. Deliberately doesn't defend against DNS rebinding (a
 *  TOCTOU window between this check and the actual fetch a few lines
 *  later in the caller) -- real protection for that needs pinning the
 *  resolved address into the fetch itself, which is more machinery than
 *  a single-user, same-machine tool's threat model (the token that guards
 *  these routes isn't a real secret either, see config.ts) justifies. */
export async function assertSafeExternalUrl(rawUrl: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError(`"${rawUrl}" is not a valid URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnsafeUrlError(`"${rawUrl}" must be http:// or https://, not "${parsed.protocol}".`);
  }

  // WHATWG URL keeps the brackets on an IPv6 literal host (e.g. "[::1]")
  // -- net.isIP needs them stripped to recognize it as an address at all.
  const hostname = parsed.hostname;
  const bareHostname = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  const literalFamily = net.isIP(bareHostname);
  if (literalFamily) {
    if (isPrivateAddress(bareHostname, literalFamily)) {
      throw new UnsafeUrlError(`"${rawUrl}" is a private/internal address, refusing to fetch it.`);
    }
    return;
  }

  let addresses: { address: string; family: number }[];
  try {
    addresses = await dns.promises.lookup(hostname, { all: true });
  } catch (err) {
    throw new UnsafeUrlError(
      `Could not resolve host "${hostname}": ${err instanceof Error ? err.message : String(err)}`
    );
  }
  for (const { address, family } of addresses) {
    if (isPrivateAddress(address, family)) {
      throw new UnsafeUrlError(
        `"${rawUrl}" (host "${hostname}") resolves to a private/internal address (${address}), refusing to fetch it.`
      );
    }
  }
}
