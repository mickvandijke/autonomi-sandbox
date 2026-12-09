# autonomi-sandbox

The files served on every subdomain of `autonomi-sandbox.com`, the script
sandbox of the Autonomi browser extension.

A website stored on the Autonomi Network opens at
`https://<address>.autonomi-sandbox.com/`, so the browser gives it an address
of its own and its scripts run as that site alone. This domain does not hold
or serve any website. It serves two static files, the same on every subdomain
and path:

- `public/index.html`: a short page that installs the service worker.
- `public/sw.js`: the service worker. It answers every request of the site
  with files the extension fetches from the network and verifies. Without the
  extension, a subdomain shows only the "Connecting" page.

`public/_headers` sets the response headers, and `wrangler.jsonc` deploys the
folder to Cloudflare as a Worker with static assets on the route
`*.autonomi-sandbox.com/*`.

## Updating the files

Both files are built by the extension. After `npm run build` there, copy
`dist-site-domain/index.html` and `dist-site-domain/sw.js` into `public/`,
without the worker's last `//# sourceMappingURL=` line, and commit.

## Testing on this machine

`serve.mjs` serves the same sandbox on every subdomain of localhost:

```bash
node serve.mjs                                          # public/, on localhost:8791 (PORT to change)
node serve.mjs ../ant-browser-extension/dist-site-domain   # a worker built in the extension's folder
```

Set the extension's site domain to `localhost:8791` (Website scripts in its
settings) and use a site's **Open in sandbox** link. The script lists each
request it gets, which is everything the domain learns.

## Deploying

Connect this repository to Cloudflare (Workers & Pages, import a repository);
every push to the main branch is then deployed. By hand: `npx wrangler deploy`.

The zone needs a proxied wildcard DNS record (`*`, type `AAAA`, value `100::`).

## Care

Whoever can change `public/sw.js` controls every website opened on this
domain. Keep the repository and the Cloudflare account protected, and keep
request logging off: the domain sees the address of each website a visitor
opens.
