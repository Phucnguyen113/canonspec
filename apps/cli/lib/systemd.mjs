// The systemd service a team server runs as (`screen-spec serve` installs it), and the nginx block
// printed for `--behind-proxy`. Nothing here runs systemctl or sudo by itself: callers pass `run`.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export const UNIT_PATH = '/etc/systemd/system/screen-spec.service';
export const SERVICE = 'screen-spec';

// What systemd would split, expand or unquote in a unit line: never escaped, refused.
const UNSAFE = /[\s%$"'\\]/;

const NAMED = 'a space or one of % $ " \' \\';

/** Checks the values a unit would hold, throwing one sentence for the first that systemd would
 * split, expand or unquote. They are refused, never escaped. */
export function checkUnitPaths({ user, home, nodePath, entry }) {
  const bad = (v) => typeof v !== 'string' || !isAbsolute(v) || UNSAFE.test(v);
  if (typeof home === 'string' && !isAbsolute(home)) {
    throw new Error(`The data home ${JSON.stringify(home)} is not an absolute path; set SCREEN_SPEC_HOME to one, such as /srv/screen-spec, and run again.`);
  }
  if (bad(home) || bad(entry)) {
    throw new Error(
      `The data home ${JSON.stringify(home)} has ${NAMED} in its path, which a systemd unit cannot hold; ` +
        'set SCREEN_SPEC_HOME to a plain path such as /srv/screen-spec and run again.',
    );
  }
  if (bad(nodePath)) {
    throw new Error(
      `Node is installed at ${JSON.stringify(nodePath)}, which has ${NAMED} that a systemd unit cannot run; ` +
        'install Node at a plain path such as /usr/bin/node and run again.',
    );
  }
  if (typeof user !== 'string' || user === '' || UNSAFE.test(user)) throw new Error('This user name cannot be written into a systemd unit; run this as a user with a plain name.');
}

/** The unit file: runs `<nodePath> <entry> __serve` as `user` with SCREEN_SPEC_HOME=<home>. */
export function unitFile({ user, home, nodePath, entry }) {
  checkUnitPaths({ user, home, nodePath, entry });
  return `[Unit]
Description=Screen-spec team server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${user}
Environment=SCREEN_SPEC_HOME=${home}
ExecStart=${nodePath} ${entry} __serve
Restart=on-failure
RestartSec=5
KillMode=mixed
TimeoutStopSec=60
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
`;
}

/**
 * Installs the unit and (re)starts the service: the unit goes through a private temp file and
 * `sudo install`, then daemon-reload, enable, restart. stdio is inherited so sudo can ask for a
 * password. A failing step throws naming its command (never the unit text); nothing after it runs.
 */
export function installService({ unit, run }) {
  const dir = mkdtempSync(join(tmpdir(), 'screen-spec-unit-'));
  const tmp = join(dir, 'screen-spec.service');
  try {
    writeFileSync(tmp, unit, { mode: 0o600 });
    const steps = [
      ['install', '-m', '0644', tmp, UNIT_PATH],
      ['systemctl', 'daemon-reload'],
      ['systemctl', 'enable', SERVICE],
      ['systemctl', 'restart', SERVICE],
    ];
    for (const args of steps) {
      const r = run('sudo', args, { stdio: 'inherit' });
      if (r.error || r.status !== 0) {
        const why = r.error ? r.error.message : `exit ${r.status ?? r.signal}`;
        throw new Error(`"sudo ${args.join(' ')}" failed (${why}); the service was not started.`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The nginx server block for a team server behind the operator's own nginx (`--behind-proxy`):
 * everything to the front proxy on loopback, WebSockets and SSE included. */
export function nginxSnippet(domain, port) {
  return `# Screen-spec at https://${domain}. TLS is yours: after adding this block, run
# sudo certbot --nginx -d ${domain}   (it adds the certificate and the 443 listener)
server {
    listen 80;
    server_name ${domain};

    location / {
        proxy_pass http://127.0.0.1:${port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 3600s;
        client_max_body_size 30m;
    }
}
`;
}
