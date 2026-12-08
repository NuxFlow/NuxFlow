/**
 * Sets the HTTP status code on the current SSR response. No-op on the client.
 * Isolated here so the h3 v1 -> v2 (`event.res.status = ...`) migration only touches one file.
 */
export function setSsrResponseStatus(status: number): void {
  if (!import.meta.server) return
  const requestEvent = useRequestEvent()
  if (requestEvent) setResponseStatus(requestEvent, status)
}
