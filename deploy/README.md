# Putting the site on the VPS under /worldmusic

The site is plain static files in `site/`. Nothing needs to be installed or built on the server.

## 1. Get the files (once)

```bash
sudo git clone https://github.com/bjartesorensen/worldmusic /opt/worldmusic
```

## 2. Serve `site/` at `/worldmusic`

Pick whichever matches the web server:

**Any server (simplest)** – link it into the existing web root (adjust the web root path):

```bash
sudo ln -s /opt/worldmusic/site /var/www/html/worldmusic
```

**nginx** – inside the existing `server { }` block, then `sudo nginx -s reload`:

```nginx
location /worldmusic/ {
    alias /opt/worldmusic/site/;
    location ~* \.json$ { add_header Cache-Control "max-age=300"; }
}
location = /worldmusic { return 301 /worldmusic/; }
```

**Apache** – in the site config, then `sudo systemctl reload apache2`:

```apache
Alias /worldmusic /opt/worldmusic/site
<Directory /opt/worldmusic/site>
    Require all granted
</Directory>
```

## 3. Keep it up to date (once)

GitHub collects fresh charts every week and commits them to the repository. This
makes the server pick up new charts and site changes every 30 minutes:

```bash
( sudo crontab -l 2>/dev/null; echo '*/30 * * * * git -C /opt/worldmusic pull -q --ff-only' ) | sudo crontab -
```
