// yellowslot.pages.dev: forwards every request to the YellowSlot Worker (service binding APP).
// The request URL stays on pages.dev, so the Worker builds links for this host.
const WORKER_HOST = "yellowslot.alaminmomoh.workers.dev";

export default {
  async fetch(request, env) {
    const res = await env.APP.fetch(request);
    const loc = res.headers.get("Location");
    if (!loc || !loc.includes(WORKER_HOST)) return res;
    const headers = new Headers(res.headers);
    headers.set("Location", loc.replace(`https://${WORKER_HOST}`, new URL(request.url).origin));
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  },
};
