"use client";
/* Calls — the person's NidusFlow follow-ups (the NidusFlow "Daily" list), shown inside Task Management.
   Reads and writes the NidusFlow tables directly (same Supabase project, same login, NidusFlow's own
   row-level security decides what each person may see and change):
   - Done        -> nf_followups.status = 'Completed', reached = 'Yes'
   - No response -> nf_followups.status = 'Completed', reached = 'No'
   - Follow-up   -> the call is marked 'Rescheduled' and a new 'Pending' follow-up is created (rescheduled_from / moved_to)
   - Cancel      -> nf_followups.status = 'Cancelled'
   NidusFlow's existing trigger (nf_tm_followup_trg) keeps the matching "nf-<id>" task in Task Management in step. */
import React, { useState, useEffect, useMemo, useCallback } from "react";
import { getSupabase } from "@/lib/supabase";
import { friendlyError } from "@/lib/errors";

const NF_URL = "https://nidusflow-crm.vercel.app/opportunities/";
const pad = (n) => String(n).padStart(2, "0");
const dayKeyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayKey = () => dayKeyOf(new Date());
const fmtTime = (iso) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const fmtDay = (iso) => new Date(iso).toLocaleDateString("en-US", { weekday: "short", day: "numeric", month: "short" });
const localInput = (d) => `${dayKeyOf(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const card = "bg-white border border-line rounded-2xl shadow-card";
const inputCls = "w-full px-3.5 py-2.5 rounded-xl border border-line bg-bg focus:bg-white focus:border-purple outline-none text-sm text-ink transition-colors";

function Svg({ d, size = 16, className = "" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" className={className}>{d}</svg>
  );
}
const PHONE = <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z" />;
const REFRESH = <><path d="M21 12a9 9 0 1 1-3.2-6.9" /><path d="M21 3v6h-6" /></>;
const LINK = <><path d="M14 3h7v7" /><path d="M10 14 21 3" /><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5" /></>;

const TABS = [
  { key: "pending", label: "Pending" },
  { key: "followup", label: "Follow-up" },
  { key: "done", label: "Done" },
  { key: "noresp", label: "No response" },
  { key: "cancelled", label: "Cancelled" },
];
function tabOf(f) {
  if (f.status === "Pending") return "pending";
  if (f.status === "Rescheduled") return "followup";
  if (f.status === "Completed") return f.reached === "No" ? "noresp" : "done";
  if (f.status === "Cancelled") return "cancelled";
  return "pending";
}
const BADGE = {
  pending: "bg-purpleLight/20 text-purple",
  followup: "bg-amber-100 text-amber-700",
  done: "bg-emerald-100 text-emerald-700",
  noresp: "bg-rose-100 text-rose-700",
  cancelled: "bg-slate-100 text-slateText",
};

async function loadCalls(sb, uid, fromKey, toKey) {
  const from = new Date(fromKey + "T00:00:00");
  const to = new Date(toKey + "T23:59:59");
  // pending calls from earlier days stay on the list (overdue), so look back further for those
  const lookBack = new Date(from.getTime() - 60 * 86400000);
  const { data: rows, error } = await sb.from("nf_followups")
    .select("id, opp_id, contact_id, assigned_to, title, method, scheduled_at, status, outcome, notes, next_action, reached, completed_at, reason, rescheduled_from, moved_to")
    .gte("scheduled_at", lookBack.toISOString()).lte("scheduled_at", to.toISOString())
    .order("scheduled_at", { ascending: true }).limit(2000);
  if (error) throw error;
  const oppIds = [...new Set((rows || []).map(r => r.opp_id).filter(Boolean))];
  const opps = {};
  for (let i = 0; i < oppIds.length; i += 200) {
    const { data, error: e } = await sb.from("nf_opportunities")
      .select("id, assigned_to, priority, company_id, contact_id, product_id").in("id", oppIds.slice(i, i + 200));
    if (e) throw e;
    (data || []).forEach(o => { opps[o.id] = o; });
  }
  // only my calls: assigned to me, or (no one named on the call) the opportunity is mine
  const mine = (rows || []).filter(r => (r.assigned_to || (opps[r.opp_id] || {}).assigned_to) === uid);
  const companyIds = new Set(), contactIds = new Set(), productIds = new Set();
  mine.forEach(r => {
    const o = opps[r.opp_id] || {};
    if (o.company_id) companyIds.add(o.company_id);
    if (o.product_id) productIds.add(o.product_id);
    const c = r.contact_id || o.contact_id; if (c) contactIds.add(c);
  });
  const fetchMap = async (table, cols, ids) => {
    const out = {}; const list = [...ids];
    for (let i = 0; i < list.length; i += 200) {
      const { data } = await sb.from(table).select(cols).in("id", list.slice(i, i + 200));
      (data || []).forEach(x => { out[x.id] = x; });
    }
    return out;
  };
  const [companies, contacts, products] = await Promise.all([
    fetchMap("nf_companies", "id, name, phone", companyIds),
    fetchMap("nf_contacts", "id, name, phone, designation", contactIds),
    fetchMap("nf_products", "id, name", productIds),
  ]);
  return mine.map(r => {
    const o = opps[r.opp_id] || {};
    const co = companies[o.company_id] || {};
    const ct = contacts[r.contact_id || o.contact_id] || {};
    return {
      ...r,
      priority: o.priority || "",
      company: co.name || "Company",
      contactName: ct.name || "",
      designation: ct.designation || "",
      phone: ct.phone || co.phone || "",
      product: (products[o.product_id] || {}).name || "",
      tab: tabOf(r),
      day: dayKeyOf(new Date(r.scheduled_at)),
    };
  }).filter(r => r.day >= fromKey || r.tab === "pending");
}

function Modal({ title, children, onClose }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={onClose}>
      <div className={`${card} w-full sm:max-w-md p-5 rounded-b-none sm:rounded-2xl max-h-[90vh] overflow-y-auto`} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-display font-semibold text-ink">{title}</h3>
          <button onClick={onClose} className="text-slateText hover:text-ink text-xl leading-none px-2" aria-label="Close">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ActionModal({ call, kind, onClose, onSave }) {
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(11, 0, 0, 0);
  const [note, setNote] = useState("");
  const [nextOn, setNextOn] = useState(kind === "followup");
  const [nextAt, setNextAt] = useState(localInput(tomorrow));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const titles = { done: "Call done", noresp: "No response", followup: "Follow-up later", cancel: "Cancel call" };
  const save = async () => {
    setErr("");
    if (nextOn && !nextAt) { setErr("Pick the next call date and time."); return; }
    setBusy(true);
    try { await onSave({ note: note.trim(), nextAt: nextOn ? new Date(nextAt).toISOString() : null }); onClose(); }
    catch (e) { setErr(friendlyError(e)); }
    setBusy(false);
  };
  return (
    <Modal title={titles[kind]} onClose={onClose}>
      <p className="text-sm text-ink font-medium">{call.company}</p>
      <p className="text-xs text-slateText mb-4">{[call.contactName, call.phone].filter(Boolean).join(" · ")}</p>
      <label className="block text-xs font-semibold text-slateText mb-1.5">
        {kind === "cancel" ? "Reason" : kind === "followup" ? "Why later? (optional)" : "What happened? (optional)"}
      </label>
      <textarea className={inputCls} rows={3} value={note} onChange={e => setNote(e.target.value)}
        placeholder={kind === "done" ? "e.g. Interested, send price" : kind === "noresp" ? "e.g. Phone off" : ""} />
      {kind !== "cancel" && (
        <div className="mt-4">
          {kind !== "followup" && (
            <label className="flex items-center gap-2 text-sm text-ink mb-2 cursor-pointer select-none">
              <input type="checkbox" checked={nextOn} onChange={e => setNextOn(e.target.checked)} className="w-4 h-4" />
              Set a next follow-up call
            </label>
          )}
          {nextOn && (
            <>
              <label className="block text-xs font-semibold text-slateText mb-1.5">Next call</label>
              <input type="datetime-local" className={inputCls} value={nextAt} onChange={e => setNextAt(e.target.value)} />
            </>
          )}
        </div>
      )}
      {err && <p className="text-sm text-red-500 mt-3">{err}</p>}
      <div className="flex gap-2 mt-5">
        <button onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-line text-ink text-sm font-medium">Back</button>
        <button onClick={save} disabled={busy} className="flex-1 py-2.5 rounded-xl bg-purple text-white text-sm font-semibold disabled:opacity-60">
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </Modal>
  );
}

export default function CallsPage({ user, searchQuery = "" }) {
  const sb = getSupabase();
  const [day, setDay] = useState(todayKey());
  const [tab, setTab] = useState("pending");
  const [calls, setCalls] = useState(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);
  const [action, setAction] = useState(null); // { call, kind }

  const reload = useCallback(async () => {
    setLoading(true); setErr("");
    try { setCalls(await loadCalls(sb, user.id, day, day)); }
    catch (e) { setErr(friendlyError(e)); }
    setLoading(false);
  }, [sb, user.id, day]);

  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === "visible") reload(); };
    document.addEventListener("visibilitychange", onVis);
    const t = setInterval(() => { if (document.visibilityState === "visible") reload(); }, 60000);
    return () => { document.removeEventListener("visibilitychange", onVis); clearInterval(t); };
  }, [reload]);

  const isToday = day === todayKey();
  const shown = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (calls || []).filter(c => {
      if (c.tab === "pending") {
        // the selected day's pending calls; on today also the ones left over from earlier days
        if (!(c.day === day || (isToday && c.day < day))) return false;
      } else if (c.day !== day) return false;
      if (!q) return true;
      return [c.company, c.contactName, c.phone, c.product, c.title, c.notes].join(" ").toLowerCase().includes(q);
    });
  }, [calls, day, isToday, searchQuery]);
  const counts = useMemo(() => {
    const out = {}; TABS.forEach(t => { out[t.key] = 0; });
    shown.forEach(c => { out[c.tab] += 1; });
    return out;
  }, [shown]);
  const list = shown.filter(c => c.tab === tab);

  // ---- writes (NidusFlow rules decide who may change what) ----
  const nowIso = () => new Date().toISOString();
  const touchOpp = async (c) => { try { await sb.from("nf_opportunities").update({ last_contact_at: nowIso() }).eq("id", c.opp_id); } catch (e) { /* not critical */ } };
  const createNext = async (c, at, extra = {}) => {
    const { data, error } = await sb.from("nf_followups").insert({
      opp_id: c.opp_id, contact_id: c.contact_id, assigned_to: c.assigned_to || user.id,
      title: c.title, method: c.method || "Phone Call", scheduled_at: at, status: "Pending", ...extra,
    }).select("id").single();
    if (error) throw error;
    return data.id;
  };
  const finish = async (c, reached, { note, nextAt }) => {
    const { error } = await sb.from("nf_followups").update({
      status: "Completed", reached, outcome: note || (reached === "No" ? "No response" : null),
      completed_at: nowIso(), completed_by: user.id,
    }).eq("id", c.id);
    if (error) throw error;
    if (nextAt) await createNext(c, nextAt);
    await touchOpp(c);
  };
  const followUp = async (c, { note, nextAt }) => {
    const newId = await createNext(c, nextAt, { rescheduled_from: c.id, notes: c.notes });
    const { error } = await sb.from("nf_followups").update({
      status: "Rescheduled", moved_to: newId, reason: note || null, completed_at: nowIso(), completed_by: user.id,
    }).eq("id", c.id);
    if (error) throw error;
  };
  const cancel = async (c, { note }) => {
    const { error } = await sb.from("nf_followups").update({ status: "Cancelled", reason: note || null }).eq("id", c.id);
    if (error) throw error;
  };
  const onSave = async (vals) => {
    const { call, kind } = action;
    if (kind === "done") await finish(call, "Yes", vals);
    else if (kind === "noresp") await finish(call, "No", vals);
    else if (kind === "followup") await followUp(call, vals);
    else await cancel(call, vals);
    await reload();
  };

  return (
    <div>
      <div className={`${card} p-4 mb-4 flex flex-wrap items-end gap-3`}>
        <div>
          <label className="block text-xs font-semibold text-slateText mb-1.5">Day</label>
          <input type="date" className={inputCls} value={day} onChange={e => e.target.value && setDay(e.target.value)} />
        </div>
        {!isToday && (
          <button onClick={() => setDay(todayKey())} className="px-3 py-2.5 rounded-xl border border-line text-sm text-ink">Today</button>
        )}
        <button onClick={reload} disabled={loading} className="ml-auto flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-line text-sm text-ink disabled:opacity-60">
          <Svg d={REFRESH} size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
        <p className="w-full text-xs text-slateText">
          From NidusFlow. Changes here are saved to NidusFlow too.
        </p>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-1 mb-4">
        {TABS.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`shrink-0 px-3.5 py-2 rounded-xl text-sm font-medium border transition-colors ${tab === t.key ? "bg-purple text-white border-purple" : "bg-white text-ink border-line"}`}>
            {t.label} <span className={`ml-1 text-xs ${tab === t.key ? "text-white/80" : "text-slateText"}`}>{counts[t.key]}</span>
          </button>
        ))}
      </div>

      {err && <p className="text-sm text-red-500 bg-red-50 border border-red-100 rounded-xl px-3.5 py-2.5 mb-4">{err}</p>}
      {calls === null && !err && <p className="text-sm text-slateText">Loading calls…</p>}
      {calls !== null && list.length === 0 && (
        <div className={`${card} p-8 text-center`}>
          <p className="font-medium text-ink">No calls here</p>
          <p className="text-sm text-slateText mt-1">Follow-ups assigned to you in NidusFlow show up here.</p>
        </div>
      )}

      <div className="space-y-3">
        {list.map(c => {
          const overdue = c.tab === "pending" && c.day < todayKey();
          return (
            <div key={c.id} className={`${card} p-4`}>
              <div className="flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-semibold text-ink truncate">{c.company}</p>
                    <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${BADGE[c.tab]}`}>{TABS.find(t => t.key === c.tab).label}</span>
                    {overdue && <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">Overdue · {fmtDay(c.scheduled_at)}</span>}
                  </div>
                  <p className="text-sm text-slateText mt-0.5">
                    {[c.contactName && (c.designation ? `${c.contactName} (${c.designation})` : c.contactName), c.product, c.method].filter(Boolean).join(" · ")}
                  </p>
                  <p className="text-xs text-slateText mt-1">{fmtTime(c.scheduled_at)}{c.priority ? ` · ${c.priority}` : ""}</p>
                  {(c.title || c.notes || c.outcome || c.reason) && (
                    <p className="text-sm text-ink mt-2 whitespace-pre-line">{[c.title && c.title !== c.method ? c.title : "", c.notes, c.outcome && `Result: ${c.outcome}`, c.reason && `Reason: ${c.reason}`].filter(Boolean).join("\n")}</p>
                  )}
                </div>
                <div className="flex flex-col items-end gap-2 shrink-0">
                  {c.phone && (
                    <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500 text-white text-sm font-semibold">
                      <Svg d={PHONE} size={14} /> Call
                    </a>
                  )}
                  <a href={NF_URL + c.opp_id} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-purple">
                    NidusFlow <Svg d={LINK} size={12} />
                  </a>
                </div>
              </div>
              {c.phone && <p className="text-xs text-slateText mt-2">{c.phone}</p>}
              {c.tab === "pending" && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
                  <button onClick={() => setAction({ call: c, kind: "done" })} className="py-2 rounded-xl bg-emerald-50 text-emerald-700 text-sm font-semibold border border-emerald-100">Done</button>
                  <button onClick={() => setAction({ call: c, kind: "noresp" })} className="py-2 rounded-xl bg-rose-50 text-rose-700 text-sm font-semibold border border-rose-100">No response</button>
                  <button onClick={() => setAction({ call: c, kind: "followup" })} className="py-2 rounded-xl bg-amber-50 text-amber-700 text-sm font-semibold border border-amber-100">Follow-up</button>
                  <button onClick={() => setAction({ call: c, kind: "cancel" })} className="py-2 rounded-xl border border-line text-slateText text-sm font-medium">Cancel</button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {action && <ActionModal call={action.call} kind={action.kind} onClose={() => setAction(null)} onSave={onSave} />}
    </div>
  );
}
