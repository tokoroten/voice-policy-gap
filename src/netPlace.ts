// 呼び先の URL が「この PC の中」か「組織内の別の機器」か「外」かを分ける。
// 手元の LLM（provider: local）は、この PC の中だけを既定で許す。組織内の別の機器へ送るのは、利用者が認めてから。
export type NetPlace = "this-pc" | "lan" | "outside" | "unknown";

export function netPlace(url: string | undefined): NetPlace {
  if (!url) return "unknown";
  let h: string;
  try { h = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase(); } catch { return "unknown"; }
  if (h === "localhost" || h === "::1" || h === "0.0.0.0" || /^127\./.test(h) || h === "host.docker.internal") return "this-pc";
  if (h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".internal") || !h.includes(".")) return "lan";
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^169\.254\./.test(h) || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) return "lan";
  return "outside";
}
