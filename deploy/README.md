# Putting the site on the VPS under /worldmusic

The site is plain static files (`site/`). Nothing is installed or built on the server.
GitHub Actions copies the files over SSH (`.github/workflows/deploy.yml`) on every push to
`main` and after every chart collection – the same approach as the `whatif` project.

## 1. Repository secrets (once)

GitHub → this repository → Settings → Secrets and variables → Actions. Secrets are per
repository, so the ones used for `whatif` have to be entered here as well:

| Secret | Value |
| --- | --- |
| `VPS_HOST` | The VPS address or IP |
| `VPS_USER` | The login user |
| `VPS_SSH_KEY` | The private deploy key (the whole file contents) |
| `VPS_PORT` | Optional, default `22` |
| `VPS_PATH` | Optional, default `worldmusic` in the user's home folder |

Until these are set the deploy job finishes with a warning and copies nothing.

## 2. Serve the folder at /worldmusic (once)

The files land in `~/worldmusic` (or `VPS_PATH`). Point the web server at that folder.

**Caddy** – inside the existing site block, before its catch-all, then `sudo systemctl reload caddy`:

```
redir /worldmusic /worldmusic/ 308
handle_path /worldmusic/* {
	root * /home/USER/worldmusic
	encode gzip
	file_server
}
```

**nginx** – inside the existing `server { }` block, then `sudo nginx -s reload`:

```nginx
location /worldmusic/ { alias /home/USER/worldmusic/; }
location = /worldmusic { return 301 /worldmusic/; }
```

Or set `VPS_PATH` to a folder the web server already serves, e.g. `/var/www/html/worldmusic`
(the deploy user must be able to write there) and skip this step.
