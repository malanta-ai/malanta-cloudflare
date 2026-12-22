// Passing a request on to the site (Gateway's next()) at most once. The Worker fails open: on its own errors it
// lets the request through. But if passing it on already happened and that failed (Gateway's connection closed,
// as with long-polling clients), sending it again could repeat it, for example a form submission. So the
// recovery path answers with an error instead.
export function forwarder(next) {
  let forwarded = false;
  return {
    forward(request) {
      forwarded = true;
      return next(request);
    },
    get forwarded() {
      return forwarded;
    },
    recover(request) {
      if (forwarded) return new Response("The connection to the site was closed.", { status: 502 });
      forwarded = true;
      return next(request);
    },
  };
}

// The error Gateway's connection to the Worker raises when it closes while the request is with the site, for
// example when the user's app gives up or cancels (code 4499) or the connection drops (code 1006). Not the
// Worker's fault, so it is logged as an event of its own rather than as an error.
export function closedWhileForwarded(err) {
  return /WebSocket closed before session completed/.test(String(err && err.message || err));
}

// A page the user chose to continue to on a flagged site, marked so the browser doesn't store it. A stored copy
// would show on later visits without a request, so the Worker could neither warn again once the one-hour
// acknowledgment ends nor log the visit. Status, headers and body pass through unchanged otherwise; the body
// streams and is never read.
export function notStored(response) {
  const r = new Response(response.body, response);
  r.headers.set("cache-control", "no-store");
  r.headers.delete("expires");
  return r;
}

// Gateway requires responses without a body for HEAD requests (and for 204, 205 and 304, which the Worker never
// produces). Applied to the Worker's own responses: block, warning, test and status pages, and errors.
export function withoutBodyForHead(request, response) {
  if (request.method !== "HEAD" || response.body === null) return response;
  return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
}
