// The names a request is checked under: the host, then every parent domain, so an entry covers the name
// and its subdomains. There is no public-suffix boundary; keeping suffixes such as github.io out of the
// feed is the feed's job. An IP literal is checked as is.
export function candidateNames(host) {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (/^[\d.]+$/.test(name) || name.startsWith("[")) return [name];
  const labels = name.split(".");
  return labels.map((_, i) => labels.slice(i).join("."));
}
