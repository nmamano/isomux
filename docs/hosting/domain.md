# Run an office at your own domain

Use an existing Ubuntu or Debian Linux computer with systemd, a normal user
account with sudo access, an AI provider account, and a domain you control.
Keep the computer powered on. This setup uses Caddy to serve the office and app
addresses over HTTPS.

You need a public IP address that accepts inbound TCP ports 80 and 443. If your
internet provider uses carrier-grade NAT, use the Funnel guide or a VPS instead.
The public address exposes your home or server IP.

<!-- include: install -->

<!-- include: claim -->

<!-- include: service -->

## Point the domain at your computer

1. Give the computer a stable address on your home network, using your router's
   DHCP reservation settings.
2. Forward TCP ports 80 and 443 on the router to that computer. On a rented
   server, allow those ports in the provider firewall instead.
3. In the domain's DNS settings, point an A record for `office` at your public
   IPv4 address. Add `*.office` with the same address for apps.
4. Allow ports 80 and 443 in the computer's firewall. Keep office port 4000 and
   app ports closed to the public internet. If the public IP changes, update
   both DNS records, or configure your DNS provider's dynamic DNS client.

Replace `office.example.com` in the next steps with your chosen domain.
Do not add an AAAA record unless you have also configured IPv6 routing and the
IPv6 firewall.

## Install and configure Caddy

On the server, install the pinned Caddy Debian package from its GitHub release.
The commands verify its SHA512 checksum before installation.

```sh
(
set -eu
sudo rm -f /etc/apt/sources.list.d/caddy-stable.list /usr/share/keyrings/caddy-stable-archive-keyring.gpg
sudo apt update
sudo apt install -y curl ca-certificates
version=2.11.7
arch=$(dpkg --print-architecture)
case "$arch" in amd64|arm64) ;; *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; esac
asset="caddy_${version}_linux_${arch}.deb"
base="https://github.com/caddyserver/caddy/releases/download/v${version}"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
chmod 755 "$stage"
cd "$stage"
curl -fsSL "$base/$asset" -o "$asset"
curl -fsSL "$base/caddy_${version}_checksums.txt" -o checksums.txt
awk -v asset="$asset" '$2 == asset { if (length($1) != 128 || $1 ~ /[^0-9a-fA-F]/ || NF != 2) exit 1; print $1 "  " asset; found++ } END { if (found != 1) exit 1 }' checksums.txt > selected.sha512
sha512sum --check selected.sha512
chmod 644 "$asset"
sudo apt install -y "./$asset"
)
```

These commands remove the old Caddy repository files without removing Caddy.
For later Caddy upgrades, repeat them with the version from the
[Caddy releases](https://github.com/caddyserver/caddy/releases) page.

If Caddy already serves another site, preserve its configuration and combine
these entries with it. For a new Caddy installation, open
`sudo nano /etc/caddy/Caddyfile` and replace the example configuration with:

```caddyfile
{
    admin off
    on_demand_tls {
        ask http://127.0.0.1:4000/__isomux/tls-ask
    }
}

office.example.com {
    # Keep retrying at Let's Encrypt's production server.
    tls {
        issuer acme {
            test_dir https://acme-v02.api.letsencrypt.org/directory
        }
    }
    respond /__isomux/tls-ask 404
    reverse_proxy 127.0.0.1:4000
    handle_errors 502 503 504 {
        @page {
            method GET HEAD
            header Accept *text/html*
            not path /readyz
            file {
                root /usr/local/lib/isomux
                try_files /office-down.html
            }
        }
        header @page {
            Cache-Control no-store
            Content-Type "text/html; charset=utf-8"
            X-Isomux-Page down
        }
        templates @page {
            root /
        }
        respond @page "{{include `/usr/local/lib/isomux/office-down.html` `self-hosted`}}" {err.status_code}
    }
}

*.office.example.com {
    tls {
        on_demand
    }
    reverse_proxy 127.0.0.1:4000
    handle_errors 502 503 504 {
        @page {
            method GET HEAD
            header Accept *text/html*
            not path /readyz
            file {
                root /usr/local/lib/isomux
                try_files /office-down.html
            }
        }
        header @page {
            Cache-Control no-store
            Content-Type "text/html; charset=utf-8"
            X-Isomux-Page down
        }
        templates @page {
            root /
        }
        respond @page "{{include `/usr/local/lib/isomux/office-down.html` `app`}}" {err.status_code}
    }
}
```

Save the file. In nano, press **Ctrl+O**, **Enter**, and then **Ctrl+X**.

Install the page that visitors see while the office does not answer. Run this in
the `isomux` folder that you cloned:

```sh
sudo install -D -m 644 deploy/office-down.html /usr/local/lib/isomux/office-down.html
```

Validate it and restart Caddy:

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl restart caddy
```

Caddy obtains certificates automatically. Isomux admits certificates only for
registered app names. The Caddy admin API is disabled; apply later configuration
changes with a restart.

Use `https://office.example.com` as the HTTPS office address.

<!-- include: remote-signin -->

Check the address from a
phone on cellular data. If it fails, check DNS, router forwarding, both
firewalls, and `sudo journalctl -u caddy -n 50 --no-pager`.

<!-- include: provider -->

<!-- include: invites -->

## Apps and maintenance

Registered apps get separate HTTPS addresses, such as
`notes.office.example.com`. Caddy obtains each app certificate when the app is
registered. The wildcard DNS record must continue to point at this computer.

You manage the firewall, Caddy updates, DNS, and any request-log retention.
This manual setup does not install the VPS updater or its hardening checks.

<!-- include: manual-operations -->

<!-- include: backup -->
