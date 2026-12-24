// The isolation of isomux.com on the shared VPS (compose.yaml): no container runs
// as root, writes its image or gains privileges, none publishes a port, the site
// has no route out except the allowlist proxy, and the proxy allows only the hosts
// the site calls. Caddy, the tmpfiles entries and compose agree on the socket and on
// the folder of the blog's copy.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FEED_URL } from "../blog.ts";

type Service = {
  image?: string;
  user?: string;
  read_only?: boolean;
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  privileged?: boolean;
  ports?: unknown;
  network_mode?: string;
  networks?: string[] | Record<string, unknown>;
  environment?: Record<string, string> | string[];
  command?: string[] | string;
  volumes?: (
    | { type?: string; source?: string; target?: string; read_only?: boolean }
    | string
  )[];
};
type Compose = {
  services: Record<string, Service>;
  networks?: Record<string, { internal?: boolean } | null>;
};

const dir = import.meta.dir;
const compose = Bun.YAML.parse(
  readFileSync(join(dir, "compose.yaml"), "utf8"),
) as Compose;
const services = compose.services ?? {};

function networksOf(service: Service): string[] {
  const networks = service.networks;
  if (!networks) return ["default"];
  return Array.isArray(networks) ? networks : Object.keys(networks);
}

function env(service: Service): Record<string, string> {
  const environment = service.environment ?? {};
  if (!Array.isArray(environment)) return environment;
  return Object.fromEntries(
    environment.map((line) => [
      line.slice(0, line.indexOf("=")),
      line.slice(line.indexOf("=") + 1),
    ]),
  );
}

const internal = (name: string) => compose.networks?.[name]?.internal === true;

describe("compose.yaml", () => {
  it("runs the site and the egress proxy from the pinned image", () => {
    expect(Object.keys(services).sort()).toEqual(["egress", "site"]);
    for (const service of Object.values(services))
      expect(service.image).toMatch(/^\$\{ISOMUX_SITE_IMAGE(:\?[^}]*)?\}$/);
  });

  it("hardens every service", () => {
    expect(Object.keys(services).length).toBeGreaterThan(0);
    for (const [name, service] of Object.entries(services)) {
      const where = { name };
      expect({ ...where, read_only: service.read_only }).toEqual({
        ...where,
        read_only: true,
      });
      expect({ ...where, cap_drop: service.cap_drop }).toEqual({
        ...where,
        cap_drop: ["ALL"],
      });
      expect({ ...where, cap_add: service.cap_add }).toEqual({
        ...where,
        cap_add: undefined,
      });
      expect(service.security_opt ?? []).toContain("no-new-privileges:true");
      expect(service.privileged).not.toBe(true);
      // The dedicated system user from release.env, never root.
      expect({ ...where, user: service.user }).toEqual({
        ...where,
        user: expect.stringMatching(
          /^\$\{ISOMUX_SITE_UID(:\?[^}]*)?\}:\$\{ISOMUX_SITE_GID(:\?[^}]*)?\}$/,
        ),
      });
      expect({ ...where, ports: service.ports }).toEqual({
        ...where,
        ports: undefined,
      });
      expect(service.network_mode).toBeUndefined();
    }
  });

  it("gives the site no route out except the egress proxy", () => {
    const site = services.site;
    expect(site).toBeDefined();
    const siteNetworks = networksOf(site);
    expect(siteNetworks.length).toBeGreaterThan(0);
    for (const network of siteNetworks)
      expect({ network, internal: internal(network) }).toEqual({
        network,
        internal: true,
      });
    // Every proxy variable names the egress service, on a network the two share.
    const siteEnv = env(site);
    for (const key of ["HTTPS_PROXY", "HTTP_PROXY"])
      expect({ key, value: siteEnv[key] }).toEqual({
        key,
        value: expect.stringMatching(/^http:\/\/egress:\d+$/),
      });
    const shared = networksOf(services.egress).filter((network) =>
      siteNetworks.includes(network),
    );
    expect(shared.length).toBeGreaterThan(0);
  });

  it("lets the egress proxy reach only the hosts the chat, the contact form and the blog call", () => {
    const allow = env(services.egress).EGRESS_ALLOW ?? "";
    expect(
      allow
        .split(",")
        .map((entry) => entry.trim())
        .sort(),
    ).toEqual([
      "api.anthropic.com:443",
      "api.resend.com:443",
      "challenges.cloudflare.com:443",
      "discord.com:443",
      new URL(FEED_URL).host + ":443",
    ]);
  });
});

describe("the host folders of the site container", () => {
  const site = services.site;
  /** The file that a flag of the site's command names. */
  const flag = (name: string) => {
    const command = Array.isArray(site.command)
      ? site.command
      : (site.command ?? "").split(/\s+/);
    expect(command).toContain(name);
    return command[command.indexOf(name) + 1];
  };
  const folder = (file: string) => file.slice(0, file.lastIndexOf("/"));
  // compose bind-mounts each folder into the container at the same path.
  const mounts = (site.volumes ?? []).map((volume) =>
    typeof volume === "string"
      ? {
          source: volume.split(":")[0],
          target: volume.split(":")[1],
          read_only: volume.split(":")[2] === "ro",
        }
      : volume,
  );
  const tmpfiles = readFileSync(join(dir, "isomux-site.tmpfiles.conf"), "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.trim().startsWith("#"))
    .map((line) => line.split(/\s+/));

  it("are the socket's and the blog copy's, writable, and made by tmpfiles for the site's user", () => {
    const socket = flag("--socket");
    expect(socket).toMatch(/^\/run\/[^/]+\/[^/]+\.sock$/);
    // Not under /run or /tmp: the copy is there for a restart of the server.
    const copy = flag("--blog-copy");
    expect(copy).toMatch(/^\/var\/lib\/[^/]+\/[^/]+$/);

    const folders = [folder(socket), folder(copy)].sort();
    expect(mounts.map((mount) => mount.source).sort()).toEqual(folders);
    for (const mount of mounts) {
      expect(mount.target).toBe(mount.source);
      expect(mount.read_only ?? false).toBe(false);
    }
    // The last field is the age: "-" never cleans the folder.
    expect(tmpfiles.sort((a, b) => a[1].localeCompare(b[1]))).toEqual(
      folders.map((path) => [
        "d",
        path,
        "0755",
        "isomux-site",
        "isomux-site",
        "-",
      ]),
    );
  });

  it("has the socket that Caddy connects to", () => {
    const caddy = readFileSync(join(dir, "isomux-site.caddy"), "utf8");
    expect(caddy.match(/reverse_proxy\s+(\S+)/)?.[1]).toBe(
      `unix/${flag("--socket")}`,
    );
  });
});

// The host's cloudflare_only snippet aborts a peer outside Cloudflare's ranges. In the
// HTTPS block Caddy orders abort before reverse_proxy, so an import there gates the site.
// The http:// block has no gate: Caddy orders redir before abort, so it could not run.
describe("isomux-site.caddy", () => {
  it("refuses HTTPS peers that are not Cloudflare", () => {
    const caddy = readFileSync(join(dir, "isomux-site.caddy"), "utf8");
    const block = caddy.match(
      /^isomux\.com, www\.isomux\.com \{\n([\s\S]*?)\n\}/m,
    );
    expect(block).not.toBeNull();
    const lines = block![1]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    expect(lines[0]).toBe("import cloudflare_only");
  });
});
