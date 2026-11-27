# pages-proxy

Serves https://yellowslot.pages.dev by forwarding every request to the `yellowslot` Worker through a service binding. No app code lives here.

```bash
cd ops/pages-proxy && npx wrangler pages deploy
```
