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

// Gateway requires responses without a body for HEAD requests (and for 204, 205 and 304, which the Worker never
// produces). Applied to the Worker's own responses: block, warning, test and status pages, and errors.
export function withoutBodyForHead(request, response) {
  if (request.method !== "HEAD" || response.body === null) return response;
  return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers });
}
