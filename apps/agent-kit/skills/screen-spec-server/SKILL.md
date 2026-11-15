---
name: screen-spec-server
description: Use when someone asks to install the Screen-spec team server itself (the shared server a team's agents and browsers connect to) on a Linux machine they reach over SSH, or to back up, upgrade or check a server set up with `screen-spec serve`. Connecting a repository to Screen-spec, even before any server exists, starts in screen-spec-setup
---

# Screen-spec Server

## Overview

Walk the person through turning a Linux server into their team's Screen-spec, with `screen-spec serve`. The person is often a developer, tester or BrSE, not a server admin, and the server may already run things other people rely on. So you are their careful pair of hands: you explain what each step is for, show every command before it runs, and stop when something is unexpected instead of improvising a fix on a machine you cannot see.

Two values must never reach you: the **GitHub OAuth client secret** and any **API key**. Anything typed into this chat stays in its history. The `serve` wizard asks for the secret itself, at a hidden prompt, in the person's own terminal; that is why they run the wizard, not you.

**Every command that touches the server is shown and confirmed first.** Run it as `ssh <host> '<command>'`, one at a time, after a yes for that command. Say why before any `sudo`. Commands that change something outside the server (DNS, firewall, `aws`) are confirmed the same way. If this session has no shell tool (no Bash), you cannot run anything, so do not ask for a yes to run it: give the command and ask, in this shape, "Please run this and paste the output:". Never say a check passed unless you saw its output.

Root domain or subdomain only (`spec.example.com`). A subpath (`example.com/screen-spec`) is not supported by `serve`; for that, use the from-source deploy in the Screen-spec repo's `docs/deployment.md`.

## 1. What they need

- A Linux server with systemd (Ubuntu or Debian tested), reachable with `ssh <host>`, and a normal user with sudo on it (not root).
- A domain or subdomain they control, whose DNS they can edit.
- Ports 80 and 443 open to the internet.
- A GitHub account (sign-in is GitHub OAuth).
- Optional: Docker on the server. Without it, HTML designs are off on this server; everything else works.

Ask for the SSH host (as they type it, e.g. `spec-vm` or `ubuntu@1.2.3.4`), the domain, and their GitHub login (it becomes the first admin). Then propose the first check.

## 2. Check the server

Run each after a yes:

| Check | Command | Expect |
|---|---|---|
| SSH works | `ssh <host> true` | No error. A password or host-key prompt → they run it once in their terminal first. |
| OS and user | `ssh <host> 'uname -s; . /etc/os-release; echo $PRETTY_NAME; id -un'` | `Linux`, a distribution with systemd, a user other than `root`. Root → they need a normal user with sudo; `serve` refuses root. |
| sudo | `ssh <host> 'sudo -n true'` | No error. "a password is required" → every `sudo` step is a command they run themselves with `ssh -t <host> '...'`. |
| Node | `ssh <host> 'node -v'` | `v22.12` or newer. |
| Docker | `ssh <host> 'docker info --format {{.ServerVersion}}'` | A version. |

Node missing or older → offer NodeSource's Node 22, one command at a time. The script is downloaded into their home first, so they can look at it (`ssh <host> 'less ~/nodesource_setup.sh'`) before it runs as root; sudo adds the NodeSource package source and installs a system package:

```bash
ssh <host> 'curl -fsSL https://deb.nodesource.com/setup_22.x -o ~/nodesource_setup.sh'
ssh <host> 'sudo -E bash ~/nodesource_setup.sh'
ssh <host> 'sudo apt-get install -y nodejs && rm ~/nodesource_setup.sh'
```

Docker missing → explain that HTML designs will be off until it is there, and offer the same way: download, let them look, then run it with sudo (it installs a system service):

```bash
ssh <host> 'curl -fsSL https://get.docker.com -o ~/get-docker.sh'
ssh <host> 'sudo sh ~/get-docker.sh && rm ~/get-docker.sh'
ssh <host> 'sudo usermod -aG docker $USER'
```

`docker info` answering "permission denied" means Docker is installed and only this user is missing from the `docker` group: offer just the `usermod` line, then a new SSH session. Say what it means when you offer it: members of the `docker` group can get root on that machine, so it is their call.

Install Docker before `serve` if they want it. Added later → `ssh <host> 'sudo systemctl restart screen-spec-team'` picks it up.

## 3. Network

1. Public address: `ssh <host> 'curl -fsS https://checkip.amazonaws.com'`.
2. DNS: `dig +short <domain>` on this machine must print that address. If not, give them the exact record to add at their DNS provider: type `A`, name = the part before their zone (`spec` for `spec.example.com` in `example.com`), value = the address. A proxied record (Cloudflare's orange cloud) shows other addresses: set it to DNS only. Wait, then check `dig` again. Never change DNS for them.
3. Ports 80 and 443: with the `aws` CLI on this machine and the server's security group known (`sg-...`), offer, one per port, after a yes:
   `aws ec2 authorize-security-group-ingress --group-id <sg-id> --protocol tcp --port 80 --cidr 0.0.0.0/0` (then `--port 443`).
   Otherwise tell them where: their cloud console's firewall or security group for this server. On the server, `ssh <host> 'sudo ufw status'`; active → `sudo ufw allow 80/tcp` and `sudo ufw allow 443/tcp`.

## 4. Something already on 80/443

`ssh <host> 'ss -Hltn "( sport = :80 or sport = :443 )"'`. Empty → `serve` runs Caddy, which takes 80/443 and gets the HTTPS certificate itself. Not empty (`sudo ss -Hltnp ...` shows the program, usually nginx) → `serve` refuses to start Caddy. Explain the two choices:

- **Stop it** (`sudo systemctl disable --now nginx`): only if it serves nothing else. Caddy then does HTTPS.
- **`--behind-proxy`**: nginx stays in front. At the end the wizard prints a `server` block for the domain; it goes in its own file (e.g. `/etc/nginx/sites-available/<domain>`, linked into `sites-enabled`), then `sudo nginx -t`, `sudo systemctl reload nginx`, and `sudo certbot --nginx -d <domain>` for HTTPS. Their other sites keep running.

When that web server serves other sites, label your advice as a recommendation and keep the other choice open, so the decision stays theirs, in this shape: "I recommend `--behind-proxy`, because stopping nginx would take <its other sites> down. The other choice is to stop nginx, if it serves nothing you need."

## 5. GitHub OAuth App

They create it at https://github.com/settings/applications/new (for an organization: the org's Settings → Developer settings → OAuth Apps), with:

- Homepage URL: `https://<domain>`
- Authorization callback URL: `https://<domain>/api/auth/callback/github`

Then **Generate a new client secret** and keep it in their clipboard or password manager. The **client id** is not secret; they may paste it here. The **client secret never goes into the chat**: it goes only into the wizard's hidden prompt in step 6. If they offer it, decline in so many words and point at that prompt, in this shape: "Please don't paste the client secret here: the wizard asks for it at a hidden prompt in your own terminal." If they paste it anyway, do not repeat it, use it or write it anywhere, and suggest generating a new one on the OAuth App page.

## 6. Install and run the wizard

The command is installed under `~/.screen-spec/runtime` and is not on `PATH`; use its full path. Install it (no sudo; several hundred MB, several minutes, so use a long timeout and let it finish):

```bash
ssh <host> 'npm install --prefix ~/.screen-spec/runtime screen-spec@latest'
ssh <host> '~/.screen-spec/runtime/node_modules/.bin/screen-spec version'
```

The version must be at least `cliVersion` in this kit's `screen-spec/kit.config.json` (two levels above this skill's directory).

Then **they** run the wizard in their own terminal, because it asks for the client secret (hidden) and sudo may ask for their password. Give them the exact command, with `--behind-proxy` if they chose it in step 4:

```bash
ssh -t <host> '~/.screen-spec/runtime/node_modules/.bin/screen-spec serve --domain <domain> --admin <login> --github-client-id <id>'
```

Never run `serve` yourself over a non-interactive `ssh`: with no terminal there is no hidden prompt. If they cannot use the prompt, the other way is a file only they write on the server (`--github-client-secret-file <path>`, created with `ssh -t <host> 'umask 077; cat > ~/github-secret'`, pasting the secret in their terminal and finishing with Ctrl-D); the wizard says when it can be deleted. `--database-url-file <path>` uses an existing Postgres instead of the built-in one.

The wizard checks everything, installs the systemd service `screen-spec-team`, and waits up to 3 minutes for it to answer. Ask them to paste its output (it never prints the secret). With `--behind-proxy`, help them add the printed `server` block as in step 4.

It refuses with one sentence when something is wrong (ports in use, not Linux with systemd, run as root): fix that and rerun the same command. "did not answer within 3 minutes" → `ssh <host> '~/.screen-spec/runtime/node_modules/.bin/screen-spec logs'` and `ssh <host> 'sudo journalctl -u screen-spec-team -n 50'`; show them the error lines.

## 7. Verify

`curl -fsS https://<domain>/__screen-spec/health` from this machine prints the version. Then they open `https://<domain>`, sign in with GitHub as the admin login, and add the team in **Admin → Users**. `ssh <host> '~/.screen-spec/runtime/node_modules/.bin/screen-spec status'` shows the server and renderer state.

## 8. Next

- **Members**: each signs in, creates an API key in **Settings → API Keys**, and runs **superpowers:screen-spec-setup** in their repository, choosing the team server and giving `https://<domain>`.
- **Backups**: `ssh <host> '~/.screen-spec/runtime/node_modules/.bin/screen-spec backup --out ~/screen-spec-backups'`. The wizard printed a crontab line for a nightly backup; offer to add it (`crontab -e` by them, or after a yes), and suggest copying backups off the server now and then.
- **Upgrades**: `ssh -t <host> '~/.screen-spec/runtime/node_modules/.bin/screen-spec upgrade'`; it installs the latest version and restarts the service (sudo).

## Red flags

| Thought | Reality |
|---|---|
| "They offered the client secret, I'll put it in the command" | Never. It goes only into the wizard's hidden prompt, or a file they write. Not in chat, not on a command line. Same for API keys. |
| "This check is harmless, I'll just run it" | Show it and get a yes first, every time. It is their server. |
| "I'll run `serve` over ssh myself" | It needs their terminal: hidden secret prompt, sudo password. Give them the `ssh -t` command. |
| "I'll add the DNS record / OAuth App for them" | They do it; you give the exact values and check with `dig` and `curl`. |
| "nginx is in the way, I'll stop it" | Explain both choices. Serving other sites → `--behind-proxy`. |
| "They want `/screen-spec` on their main domain" | No subpath with `serve`. A subdomain, or the from-source deploy. |
| "The output looks fine, the check passed" | Only output you saw counts. No output → ask for it. |
