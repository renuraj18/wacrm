"use client";

// ============================================================
// Abandoned checkouts — customers who left before paying. Select who to
// remind on WhatsApp. Agents and above.
// ============================================================

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCan } from "@/hooks/use-can";

interface Checkout {
  id: string;
  name: string;
  customerName: string;
  phone: string | null;
  items: string;
  total: string;
  createdAt: string;
  updatedAt: string;
  remindedAt: string | null;
}

type StatusFilter = "all" | "not_reminded" | "reminded" | "no_phone";
type SortKey = "newest" | "oldest" | "value";

const STATUS_LABELS: Record<StatusFilter, string> = {
  all: "All",
  not_reminded: "Not reminded",
  reminded: "Reminded",
  no_phone: "No phone",
};

const MIN_VALUES = [0, 500, 1000, 2000, 5000];

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** "1,499.50" → 1499.5 */
function totalValue(total: string): number {
  const n = parseFloat(total.replace(/,/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function matchesStatus(c: Checkout, status: StatusFilter): boolean {
  if (status === "reminded") return Boolean(c.remindedAt);
  if (status === "not_reminded") return Boolean(c.phone) && !c.remindedAt;
  if (status === "no_phone") return !c.phone;
  return true;
}

export default function AbandonedCheckoutsPage() {
  const canSend = useCan("send-messages");
  const [days, setDays] = useState(7);
  const [checkouts, setCheckouts] = useState<Checkout[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [minValue, setMinValue] = useState(0);
  const [sort, setSort] = useState<SortKey>("newest");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/abandoned-checkouts?days=${days}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not load checkouts");
      setCheckouts(data.checkouts);
      setSelected(new Set());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load checkouts");
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    if (canSend) void load();
  }, [canSend, load]);

  const counts = useMemo(() => {
    const out: Record<StatusFilter, number> = { all: 0, not_reminded: 0, reminded: 0, no_phone: 0 };
    for (const c of checkouts) {
      for (const key of Object.keys(out) as StatusFilter[]) if (matchesStatus(c, key)) out[key]++;
    }
    return out;
  }, [checkouts]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, "");
    const rows = checkouts.filter((c) => {
      if (!matchesStatus(c, status)) return false;
      if (minValue > 0 && totalValue(c.total) < minValue) return false;
      if (!q) return true;
      return (
        c.customerName.toLowerCase().includes(q) ||
        c.items.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        (qDigits.length >= 3 && (c.phone ?? "").includes(qDigits))
      );
    });
    return rows.sort((a, b) => {
      if (sort === "value") return totalValue(b.total) - totalValue(a.total);
      const diff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
      return sort === "oldest" ? diff : -diff;
    });
  }, [checkouts, search, status, minValue, sort]);

  const selectable = visible.filter((c) => c.phone);
  const allVisibleSelected = selectable.length > 0 && selectable.every((c) => selected.has(c.id));
  const filtersActive = search.trim() !== "" || status !== "all" || minValue > 0;

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) for (const c of selectable) next.delete(c.id);
      else for (const c of selectable) next.add(c.id);
      return next;
    });
  }

  function clearFilters() {
    setSearch("");
    setStatus("all");
    setMinValue(0);
  }

  async function remind(force: boolean) {
    setSending(true);
    try {
      const res = await fetch("/api/abandoned-checkouts/remind", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [...selected], force }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not send reminders");
      const sent = data.results.filter((r: { ok: boolean }) => r.ok).length;
      const skipped = data.results.filter((r: { skipped?: boolean }) => r.skipped).length;
      toast.success(`${sent} reminder${sent === 1 ? "" : "s"} sent${skipped ? `, ${skipped} already reminded` : ""}`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send reminders");
    } finally {
      setSending(false);
    }
  }

  if (!canSend) {
    return <p className="p-6 text-sm text-muted-foreground">You don&apos;t have access to abandoned checkouts.</p>;
  }

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-semibold text-foreground">Abandoned checkouts</h1>
        <Button variant="outline" onClick={load} disabled={loading}>{loading ? "Loading…" : "Refresh"}</Button>
        <Button onClick={() => remind(false)} disabled={sending || !selected.size}>Remind selected ({selected.size})</Button>
        <Button variant="outline" onClick={() => remind(true)} disabled={sending || !selected.size}>Remind again</Button>
      </div>

      {/* Filters */}
      <div className="space-y-3 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, phone, saree or checkout #"
              className="h-9 pl-8"
            />
          </div>
          <select
            aria-label="Period"
            className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            <option value={1}>Last 24 hours</option>
            <option value={3}>Last 3 days</option>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={60}>Last 60 days</option>
          </select>
          <select
            aria-label="Cart value"
            className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            value={minValue}
            onChange={(e) => setMinValue(Number(e.target.value))}
          >
            {MIN_VALUES.map((v) => (
              <option key={v} value={v}>{v === 0 ? "Any cart value" : `₹${v.toLocaleString("en-IN")}+`}</option>
            ))}
          </select>
          <select
            aria-label="Sort"
            className="h-9 rounded-md border border-border bg-background px-2 text-sm"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="value">Highest value</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(Object.keys(STATUS_LABELS) as StatusFilter[]).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatus(key)}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                status === key
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border text-muted-foreground hover:bg-muted"
              }`}
            >
              {STATUS_LABELS[key]} ({counts[key]})
            </button>
          ))}
          {filtersActive && (
            <button type="button" onClick={clearFilters} className="ml-auto text-xs text-muted-foreground underline">
              Clear filters
            </button>
          )}
        </div>
      </div>

      <div className="divide-y divide-border rounded-lg border border-border">
        {visible.length > 0 && (
          <label className="flex items-center gap-3 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={allVisibleSelected} disabled={!selectable.length} onChange={toggleAllVisible} />
            Select all shown with a phone ({selectable.length}) · Showing {visible.length} of {checkouts.length}
          </label>
        )}
        {visible.length === 0 && !loading && (
          <p className="p-4 text-sm text-muted-foreground">
            {checkouts.length === 0 ? "No abandoned checkouts." : "No checkouts match these filters."}
          </p>
        )}
        {visible.map((c) => (
          <label
            key={c.id}
            className={`flex items-start gap-3 p-3 ${c.remindedAt ? "bg-emerald-500/5" : ""}`}
          >
            <input type="checkbox" className="mt-1" disabled={!c.phone} checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-medium text-foreground">{c.customerName || "Customer"} · {c.phone ?? "no phone"}</p>
              <p className="truncate text-muted-foreground">{c.items}</p>
              <p className="text-muted-foreground">₹{c.total} · {c.name}</p>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span>Started {formatTime(c.createdAt)} · Last activity {formatTime(c.updatedAt)}</span>
                {c.remindedAt && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3 w-3" />
                    Reminded {formatTime(c.remindedAt)}
                  </span>
                )}
              </p>
            </div>
          </label>
        ))}
      </div>
    </div>
  );
}
