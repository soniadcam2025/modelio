// Scheduled posts: status chips, search/filter and column sort. Pure helpers so tests can
// cover the table without a browser (same idea as vcbookings.js).

export const CONTENT_STATUS_ORDER = ["", "scheduled", "draft", "posted", "simulated", "failed", "uncertain"];
export const CONTENT_STATUS_LABELS = {
  "": "All",
  scheduled: "Scheduled",
  draft: "Draft",
  posted: "Posted",
  simulated: "Simulated",
  failed: "Failed",
  uncertain: "Uncertain",
};

export function contentWhen(item) {
  return Number(item?.posted_at || item?.scheduled_at || 0);
}

export function contentCounts(items) {
  const counts = { all: 0 };
  for (const st of CONTENT_STATUS_ORDER) if (st) counts[st] = 0;
  for (const i of items || []) {
    counts.all++;
    counts[i.status] = (counts[i.status] || 0) + 1;
  }
  return counts;
}

export function filterContentItems(items, { status = "", q = "", kind = "", channel = "" } = {}) {
  const needle = String(q || "").trim().toLowerCase();
  return (items || []).filter((i) => {
    if (status && i.status !== status) return false;
    if (kind && i.kind !== kind) return false;
    if (channel && i.target !== channel) return false;
    if (needle) {
      const text = `${i.text || ""} ${i.use_caption_library ? "caption from library" : ""}`.toLowerCase();
      if (!text.includes(needle)) return false;
    }
    return true;
  });
}

export function sortContentItems(items, key = "when", dir = "desc") {
  const sign = dir === "asc" ? 1 : -1;
  const val = (i) => {
    switch (key) {
      case "when": return contentWhen(i);
      case "type": return String(i.kind || "");
      case "channel": return String(i.target || "");
      case "content": return String(i.text || (i.use_caption_library ? "(caption from library)" : "")).toLowerCase();
      case "status": return String(i.status || "");
      default: return contentWhen(i);
    }
  };
  return [...(items || [])].sort((a, b) => {
    const av = val(a), bv = val(b);
    if (av < bv) return -1 * sign;
    if (av > bv) return 1 * sign;
    return (Number(a.id) - Number(b.id)) * sign;
  });
}
