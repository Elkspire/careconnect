/**
 * A chat file the API decrypted, passed on as it comes, with the headers
 * that keep it to this browser tab: shown (a PDF or a photo), never cached,
 * never sniffed as anything else.
 */
export function chatFileResponse(res: Response): Response {
  if (!res.ok) {
    return new Response(res.status === 404 ? "Not found" : "Unavailable", { status: res.status === 404 ? 404 : 502 });
  }
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? "application/octet-stream",
      "Content-Disposition": res.headers.get("content-disposition") ?? "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
