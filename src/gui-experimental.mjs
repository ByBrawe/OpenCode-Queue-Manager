/**
 * OpenCode v2 Desktop GUI Queue Manager.
 * Source entry for the official @opencode/plugin/gui/vite preset.
 * Vite emits one CommonJS bundle in dist/gui-experimental.cjs.
 * The Desktop host provides the shared GUI SDK, Effect and Solid runtime.
 * The npm consumer does not need Vite or any GUI build dependencies.
 */
import { Plugin, Panel, Command, Style, MenuItem } from "@opencode/plugin/gui";
import { Schema } from "effect";
import { batch, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { shiftSelected, moveSelectedToEdge, dropSelected } from "./draft-order.mjs";
import { MAX_IMPORT_BYTES, draftPayloadFits, snapshotDraftRows, sameDraftRows, sameAdmissionReceipt, validQueueAdmission, awaitQueueRequest, assertNativeInbox, assertNativeMutationResponse, isCancelableUserPrompt, sameCancelablePrompt, snapshotCancelablePrompts, cancelConfirmedPrompts, CANCEL_NOT_STARTED, reserveQueueMessage, confirmQueueSubmission, findQueueAdmission } from "./queue-core.mjs";
import { LANGUAGE_OPTIONS, MESSAGES, isRtl, resolveLocale, translate } from "./i18n/index.mjs";

const MAX_REPEAT = 500;
const MAX_DRAFTS = 2000;
const MAX_IMPORT = 1000;
const PER_PAGE = 75;
const DRAFT_SCHEMA = Schema.Struct({ items: Schema.Array(Schema.String), admission: Schema.optional(Schema.Struct({ id: Schema.String, sessionID: Schema.String, text: Schema.String })) });
function assertRepeat(raw, t) {
  if (String(raw).trim() === "") throw new Error(t("error.countEmpty"));
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_REPEAT) throw new Error(t("error.countRange", { max: MAX_REPEAT }));
  return n;
}
function parseLines(raw, t) {
  const text = String(raw ?? "");
  if(text.length>MAX_IMPORT_BYTES||new TextEncoder().encode(text).byteLength>MAX_IMPORT_BYTES)throw Error(t("error.importSize"));
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!lines.length) throw new Error(t("error.linesEmpty"));
  if (lines.length > MAX_IMPORT) throw new Error(t("error.linesMax", { max: MAX_IMPORT }));
  return lines;
}
function limitDrafts(next, previous, t) {
  if (next.length > MAX_DRAFTS && next.length > previous.length) throw new Error(t("error.draftsMax", { max: MAX_DRAFTS }));
  if (!draftPayloadFits(next,previous)) throw new Error(t("error.draftBytes"));
  return next;
}
function summary(raw, max = 135) {
  const value = String(raw ?? "").replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function asMessage(item) {
  if (item.type === "user" || item.type === "synthetic") return item.payload?.text ?? "";
  return `[${item.type}]`;
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

const css = `
.oqm-root { box-sizing:border-box; color:var(--text-strong,inherit); padding:12px 12px 20px; overflow:auto; height:100%; min-width:250px; font:inherit; }
.oqm-root * { box-sizing:border-box; }
.oqm-title { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:10px; }
.oqm-title strong { font-size:15px; }
.oqm-sub { color:var(--text-muted,var(--text-weak,#91919a)); font-size:12px; line-height:1.5; }
.oqm-section { border:1px solid var(--border-base,var(--border-weak,#414149)); border-radius:9px; padding:10px; margin-bottom:10px; }
.oqm-row { display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin:7px 0; }
.oqm-row > label { flex:1 1 120px; }
.oqm-root input, .oqm-root textarea, .oqm-root select { color:inherit; background:var(--surface-raised,var(--background-base,#202026)); border:1px solid var(--border-base,#44444c); border-radius:6px; font:inherit; font-size:12px; padding:7px; min-width:0; max-width:100%; }
.oqm-root input[type=checkbox] { flex:none; accent-color:var(--text-accent,#76b0ff); }
.oqm-root textarea { display:block; width:100%; min-height:65px; resize:vertical; }
.oqm-root button { cursor:pointer; color:inherit; background:var(--surface-raised,#2a2a30); border:1px solid var(--border-base,#484852); border-radius:6px; font:inherit; font-size:12px; padding:6px 9px; overflow-wrap:anywhere; }
.oqm-root[dir="rtl"] { direction:rtl; }
.oqm-language { justify-content:flex-end; margin:0 0 8px; gap:10px; }
.oqm-language label { flex:0 1 auto; }
.oqm-root .oqm-locale { min-width:135px; max-width:215px; flex:1 1 145px; }
.oqm-feature { margin:0 0 10px; padding:6px 10px; border:1px solid var(--border-base,#414149); border-radius:8px; }
.oqm-feature summary { cursor:pointer; font-weight:600; font-size:12px; }
.oqm-feature p { margin:7px 0 4px; line-height:1.6; overflow-wrap:anywhere; }
.oqm-root button:hover:not(:disabled) { filter:brightness(1.15); }
.oqm-root button:disabled { opacity:.4; cursor:not-allowed; }
.oqm-root button.oqm-primary { border-color:var(--text-accent,#6da4ed); }
.oqm-root button.oqm-danger { border-color:#a24d55; }
.oqm-root .oqm-flex { flex:1; }
.oqm-root .oqm-number { width:82px; }
.oqm-root .oqm-search { width:100%; flex:1; }
.oqm-root .oqm-tab { padding:7px 10px; }
.oqm-root .oqm-tab[aria-selected=true] { border-color:var(--text-accent,#6da4ed); font-weight:700; }
.oqm-list { max-height:55vh; overflow:auto; border:1px solid var(--border-base,#393942); border-radius:6px; }
.oqm-item { padding:8px 6px; display:flex; gap:8px; align-items:start; border-bottom:1px solid var(--border-weak,#34343b); }
.oqm-item:last-child { border-bottom:none; }
.oqm-item[aria-selected=true] { background:var(--surface-raised,#2a2a30); }
.oqm-item.oqm-drop-before { box-shadow: inset 0 3px var(--text-accent,#76b0ff); }
.oqm-item.oqm-drop-after { box-shadow: inset 0 -3px var(--text-accent,#76b0ff); }
.oqm-drag-handle { cursor:grab !important; flex:none; padding:6px 5px !important; touch-action:manipulation; user-select:none; }
.oqm-drag-handle:active { cursor:grabbing !important; }
.oqm-bulk-actions { background:var(--surface-raised,#242429); border-radius:6px; padding:5px; }
.oqm-bulk-actions button { white-space:nowrap; }
.oqm-item .oqm-row { margin:0; }
.oqm-item:focus-within { outline:1px solid var(--text-accent,#76b0ff); outline-offset:-1px; }
.oqm-index { font-variant-numeric:tabular-nums; font-size:11px; color:var(--text-muted,#97979d); width:32px; flex:none; }
.oqm-content { min-width:0; white-space:pre-wrap; overflow-wrap:anywhere; font-size:12px; line-height:1.55; flex:1; }
.oqm-muted { color:var(--text-muted,#999); }
.oqm-status { color:var(--text-accent,#83b5ff); padding:7px 0; min-height:23px; font-size:12px; }
`;

function element(tag, className, textValue) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (textValue !== undefined) node.textContent = String(textValue);
  return node;
}
function button(text, handler, className) {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", () => {
    if (node.disabled || !node.isConnected) return;
    try { Promise.resolve(handler()).catch(err => console.error("[Queue Manager]", err)); }
    catch (err) { console.error("[Queue Manager]", err); }
  });
  return node;
}
function input(type, placeholder, className) {
  const node = element("input", className);
  node.type = type;
  if (placeholder) node.placeholder = placeholder;
  return node;
}
function wipe(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function QueueView(ctx, props) {
  // props.session MUST be read reactively: the same panel may stay mounted
  // while the host routes from one session to another.
  const session = () => props.session;
  // Host IPC-backed global preferences survive restarts and all sessions.
  const preferences = ctx.storage.store("queue-manager.preferences.v1", {
    schema: Schema.Struct({ locale: Schema.String }),
    initial: { locale: "auto" },
    scope: "global",
  });
  const languageChoice = () => {
    const value = preferences.value?.locale;
    return LANGUAGE_OPTIONS.some(({ code }) => code === value) ? value : "auto";
  };
  const language = () => resolveLocale(languageChoice(), ctx.locale?.locale?.() ?? "tr");
  const t = (key, params) => translate(language(), key, params);
  const localized = [];
  const localize = (node, key, property = "textContent") => {
    const update = () => { node[property] = t(key); };
    update();
    localized.push(update);
    return node;
  };
  const langButton = (key, handler, style) => localize(button(t(key), handler, style), key);
  const draftStore = createMemo(() => ctx.storage.store("queue-manager.drafts.v2", {
    schema: DRAFT_SCHEMA,
    initial: { items: [] },
    scope: { session: session() },
  }));
  const [section, setSection] = createSignal("draft");
  const [search, setSearch] = createSignal("");
  const [page, setPage] = createSignal(0);
  const [selected, setSelected] = createSignal([]);
  const [pendingSelected, setPendingSelected] = createSignal([]);
  const [native, setNative] = createSignal([]);
  const [nativeReady, setNativeReady] = createSignal(false);
  const [nativeError, setNativeError] = createSignal(false);
  const [nativeCheckedAt, setNativeCheckedAt] = createSignal(0);
  const [nativeSearch, setNativeSearch] = createSignal("");
  const [nativePage, setNativePage] = createSignal(0);
  const nativeMatches = createMemo(() => {
    const query = nativeSearch().trim().toLocaleLowerCase(language());
    return native().map((row,index)=>({row,index})).filter(({row}) =>
      !query || [asMessage(row),row.id,row.type,row.delivery].some(value=>String(value??"").toLocaleLowerCase(language()).includes(query)));
  });
  let lastDraftRows;
  const [busy, setBusy] = createSignal(false);
  const [publishProgress,setPublishProgress]=createSignal(undefined);
  const [stopSending,setStopSending]=createSignal(false);
  const [status, setStatus] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  let token = 0;
  let scopeEpoch = 0;
  let inboxController;
  const operationControllers = new Set();
  function abortOperations() {
    for (const controller of operationControllers) controller.abort();
    operationControllers.clear();
  }
  let disposed = false;
  // SessionRef follows live reconnections and moves; capture values, not the mutable ref.
  const scopeRef = () => {
    const ref = session();
    if (!ref?.id || !ref.key || ref.pending || !ref.location?.directory || !ref.server) return undefined;
    return { id: ref.id, key: ref.key, epoch: scopeEpoch, directory: ref.location.directory,
      workspaceID: ref.location.workspaceID, client: ref.server.client, connected: ref.server.connected };
  };
  const sameSession = (ref) => {
    const now = scopeRef();
    return !disposed && !!ref && !!now && ref.key === now.key && ref.id === now.id && ref.epoch === now.epoch &&
      ref.directory === now.directory && ref.workspaceID === now.workspaceID &&
      ref.client === now.client && ref.connected === now.connected;
  };
  const sameRows = sameDraftRows;
  const assertDraftScope = (ref, snapshot) => {
    if (!sameSession(ref)) throw new Error(t("error.sessionChanged"));
    const rows=current();
    if (snapshot && !sameRows(snapshot, rows)) throw new Error(t("error.draftsChanged"));
  };
  let dragged = null;
  let highlightedDrop = null;
  const validateDraftValue = value => {
    const invalid=()=>new Error(t("error.draftsInvalid"));
    if (!value || typeof value!=="object" || Array.isArray(value)) throw invalid();
    let rows;
    try { rows=snapshotDraftRows(value.items); } catch { throw invalid(); }
    const receipt=value.admission;
    if (receipt!==undefined && !validQueueAdmission(receipt)) throw invalid();
    return {rows,receipt:receipt===undefined?undefined:{id:receipt.id,sessionID:receipt.sessionID,text:receipt.text}};
  };
  const readDraftState = (store=draftStore()) => {
    if (!store.ready()) throw new Error(t("error.draftsLoading"));
    return validateDraftValue(store.value);
  };
  const current = () => readDraftState().rows;
  const admission = () => readDraftState().receipt;
  const mutateDrafts = (ref, store, expected, mutate) => {
    if (!sameSession(ref)) throw new Error(t("error.sessionChanged"));
    if (!store.ready()) throw new Error(t("error.draftsLoading"));
    let applied = false;
    // Persisted.update returns void and can defer while opening a store.
    // Do not allow a delayed callback to mutate a subsequently opened store.
    let live = true;
    try {
      store.update((draft) => {
        if (!live || applied || !sameSession(ref)) return;
        const snapshot=validateDraftValue(draft);
        if (!sameRows(expected,snapshot.rows)) return;
        mutate(draft);
        applied = true;
      });
    } finally { live = false; }
    if (!applied) throw new Error(t("error.draftsChanged"));
  };
  const save = (rows, ref=scopeRef(), previous=current()) => {
    assertDraftScope(ref,previous);
    const store=draftStore();
    const bounded = limitDrafts(rows,previous,t);
    // Take a detached expected value: the host owns its store snapshot.
    const expected=[...bounded];
    mutateDrafts(ref,store,previous,draft => {
      if (draft.admission) throw new Error(t("error.admissionPending"));
      draft.items = [...expected];
    });
    if(!sameSession(ref)||!store.ready()||store.value?.admission||!sameRows(expected,store.value?.items)) {
      throw new Error(t("error.draftCheckpoint"));
    }
  };
  async function verifyUncertain() {
    if(busy())return;
    const ref=scopeRef(),store=draftStore(),receipt=admission()?{...admission()}:undefined,rows=current();
    if(!receipt||!sameSession(ref)||!ref.connected||!store.ready())return;
    if(receipt.sessionID!==ref.id){error(new Error(t("error.sessionChanged")));return;}
    const sameReceipt=value=>sameAdmissionReceipt(value,receipt);
    setBusy(true);
    try {
      const state=await nativeRequest(10000,signal=>findQueueAdmission(ref.client,receipt,{signal}),ref);
      if(!sameSession(ref)||!sameReceipt(store.value?.admission)||!sameRows(rows,current()))throw new Error(t("error.draftsChanged"));
      if(state==="missing"){setStatus(t("admissionMissing"));return;}
      const detail=t(state==="pending"?"admissionQueued":"admissionDelivered");
      setStatus(detail+" "+receipt.id);
      if(rows[0]!==receipt.text){setStatus(detail+" "+t("resolveMismatchedAdmission"));return;}
      const ok=await ctx.dialogs.confirm({title:t("verifyAdmission"),description:detail+"\n"+receipt.id+"\n"+t("admissionCheckpoint"),confirm:t("save")});
      if(!ok||!sameSession(ref))return;
      if(!sameReceipt(store.value?.admission)||!sameRows(rows,current()))throw new Error(t("error.draftsChanged"));
      const verified=await nativeRequest(10000,signal=>findQueueAdmission(ref.client,receipt,{signal}),ref);
      if(!sameSession(ref))return;
      if(verified==="missing"){setStatus(t("admissionMissing"));return;}
      mutateDrafts(ref,store,rows,draft=>{
        if(!sameReceipt(draft.admission))throw new Error(t("error.draftsChanged"));
        draft.items=rows.slice(1);delete draft.admission;
      });
      if(!sameSession(ref)||store.value?.admission||!sameRows(rows.slice(1),store.value?.items))throw new Error(t("error.draftCheckpoint"));
      clearSelection();notice(t("admissionReconciled"));
    }catch(err){if(sameSession(ref))error(err);}
    finally{if(sameSession(ref)){setBusy(false);void refreshInbox(ref,true);}}
  }
  async function discardUncertain() {
    if(busy()) return;
    const ref=scopeRef(), store=draftStore(), receipt=admission()?{...admission()}:undefined, rows=current();
    if(!receipt || !sameSession(ref) || !store.ready()) return;
    const matched=receipt.sessionID===ref.id && rows[0]===receipt.text;
    setBusy(true);
    try {
      const ok=await ctx.dialogs.confirm({title:t("resolveAdmission"),description:receipt.id+"\n"+t(matched?"resolveAdmissionHelp":"resolveMismatchedAdmission"),confirm:t("resolveAdmission"),danger:true});
      if(!ok || !sameSession(ref)) return;
      mutateDrafts(ref,store,rows,draft=>{
        if(!sameAdmissionReceipt(draft.admission,receipt)) throw new Error(t("error.draftsChanged"));
        if(matched) draft.items=rows.slice(1);
        delete draft.admission;
      });
      if(!sameSession(ref)||store.value?.admission||!sameRows(matched?rows.slice(1):rows,store.value?.items))throw new Error(t("error.draftCheckpoint"));
      clearSelection();notice(t(matched?"resolvedAdmission":"resolvedMismatchedAdmission"));
    }catch(err){if(sameSession(ref))error(err);}
    finally{if(sameSession(ref))setBusy(false);}
  }
  // Explicitly unlock a missing receipt without discarding the user's text.
  // A missing lookup is not proof of historical non-execution; a later
  // publish may duplicate earlier work, so this must never be automatic.
  async function keepDraftAndUnlock() {
    if(busy())return;
    const ref=scopeRef(),store=draftStore(),receipt=admission()?{...admission()}:undefined,rows=current();
    if(!sameSession(ref)||!ref.connected||!store.ready()||!receipt||receipt.sessionID!==ref.id||rows[0]!==receipt.text)return;
    setBusy(true);
    try {
      const lookup=()=>nativeRequest(10000,signal=>findQueueAdmission(ref.client,receipt,{signal}),ref);
      const unchanged=()=>sameSession(ref)&&store.ready()&&sameAdmissionReceipt(store.value?.admission,receipt)&&sameRows(rows,store.value?.items);
      const first=await lookup();
      if(!unchanged())throw new Error(t("error.draftsChanged"));
      if(first!=="missing"){setStatus(t("keepDraftFound"));return;}
      const ok=await ctx.dialogs.confirm({title:t("keepDraftUnlock"),description:receipt.id+"\n"+t("keepDraftWarning"),confirm:t("keepDraftUnlock"),danger:true});
      if(!ok||!sameSession(ref))return;
      if(!unchanged())throw new Error(t("error.draftsChanged"));
      const second=await lookup();
      if(!unchanged())throw new Error(t("error.draftsChanged"));
      if(second!=="missing"){setStatus(t("keepDraftFound"));return;}
      mutateDrafts(ref,store,rows,draft=>{
        if(!sameAdmissionReceipt(draft.admission,receipt))throw new Error(t("error.draftsChanged"));
        delete draft.admission;
      });
      if(!sameSession(ref)||store.value?.admission||!sameRows(rows,store.value?.items))throw new Error(t("error.draftCheckpoint"));
      clearSelection();notice(t("keepDraftDone"));
    }catch(err){if(sameSession(ref))error(err);}
    finally{if(sameSession(ref)){setBusy(false);void refreshInbox(ref,true);}}
  }
  const clearSelection = () => { setSelected([]); setPage(0); };
  const error = (err) => { setStatus(`${t("error.prefix")}: ${errorMessage(err)}`); ctx.toast.show({ title: t("error.title"), description: errorMessage(err), variant: "error" }); };
  const notice = (text) => { setStatus(text); ctx.toast.show({ title: "Queue Manager", description: text, variant: "success" }); };

  async function nativeRequest(timeout,request,ref=scopeRef()){
    if(!ref?.connected||!sameSession(ref))throw new Error(t("error.sessionChanged"));
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),timeout);
    operationControllers.add(controller);
    try {
      const response=await awaitQueueRequest(controller.signal,()=>{
        if(!sameSession(ref))throw new Error(t("error.sessionChanged"));
        return request(controller.signal);
      });
      if(!sameSession(ref))throw new Error(t("error.sessionChanged"));
      return response;
    } finally {
      clearTimeout(timer);
      operationControllers.delete(controller);
    }
  }
  async function refreshInbox(ref = scopeRef(), replace = false) {
    if (!sameSession(ref) || !ref.connected) return;
    if (inboxController && !replace) return;
    inboxController?.abort();
    const controller = new AbortController();
    inboxController = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    const seq = ++token;
    setLoading(true);
    try {
      const response = await awaitQueueRequest(controller.signal,()=>{
        if(seq!==token||!sameSession(ref))throw new Error(t("error.sessionChanged"));
        return ref.client.session.inbox.list({ sessionID: ref.id }, { signal: controller.signal });
      });
      if (seq !== token || !sameSession(ref)) return;
      if (controller.signal.aborted) throw new Error("Native inbox request timed out.");
      const rows=assertNativeInbox(response,ref.id);
      const previous=new Map(native().map(item=>[item.id,item]));
      const live=new Map(rows.filter(isCancelableUserPrompt).map(item=>[item.id,item]));
      batch(()=>{
        setPendingSelected(was=>was.filter(key=>sameCancelablePrompt(previous.get(key),live.get(key))));
        setNative(rows);
      });
      setNativeError(false); setNativeReady(true); setNativeCheckedAt(Date.now());
    } catch {
      if (seq === token && sameSession(ref)) {
        // Keep the last successful snapshot for inspection, never for mutation.
        // Automatic polling must not repeatedly display error toasts.
        setNativeReady(false); setNativeError(true); setPendingSelected([]);
      }
    } finally {
      clearTimeout(timeout);
      if (inboxController === controller) inboxController = undefined;
      if (seq === token) setLoading(false);
    }
  }

  async function stageRepeated() {
    const ref = scopeRef();
    if (busy() || !sameSession(ref)) return;
    setBusy(true);
    try {
      const snapshot=current();
      if(admission())throw new Error(t("error.admissionPending"));
      const n = assertRepeat(count.value, t);
      const text = content.value.trim();
      if (!text) throw new Error(t("error.messageEmpty"));
      const ok = await ctx.dialogs.confirm({
        title: t("addDraft"),
        description: `${n} × “${summary(text, 70)}”. ${t("stageSafety")}`,
        confirm: t("addDraft"),
      });
      if (ok!==true) return;
      assertDraftScope(ref,snapshot);
      save([...snapshot, ...Array(n).fill(text)],ref,snapshot);
      if(!sameSession(ref))return;
      clearSelection();
      notice(`${n} ${t("draftWord")} ✓`);
    } catch (err) { if (sameSession(ref)) error(err); }
    finally { if(sameSession(ref))setBusy(false); }
  }
  function stageLines(raw,ref,snapshot=current()) {
    const rows=parseLines(raw,t);
    assertDraftScope(ref,snapshot);
    save([...snapshot,...rows],ref,snapshot);
    if(!sameSession(ref))return;
    clearSelection();
    notice(`${rows.length} ${t("draftWord")} ✓`);
  }
  async function addLines(raw, ref = scopeRef()) {
    if (busy() || !sameSession(ref)) return;
    setBusy(true);
    try { stageLines(raw,ref); }
    catch (err) { if (sameSession(ref)) error(err); }
    finally { if(sameSession(ref))setBusy(false); }
  }
  async function runFile(file, ref) {
    if (!file || busy() || !sameSession(ref)) return;
    setBusy(true);
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),15000);
    operationControllers.add(controller);
    try {
      const snapshot=current();
      if(admission())throw Error(t("error.admissionPending"));
      if(file.size>MAX_IMPORT_BYTES)throw Error(t("error.importSize"));
      // Keep the scope locked while reading. A second file or publish
      // cannot overtake this import, and a stale read cannot stage drafts.
      const bytes=await awaitQueueRequest(controller.signal,()=>file.slice(0,MAX_IMPORT_BYTES+1).arrayBuffer());
      if(!sameSession(ref)||controller.signal.aborted)return;
      if(bytes.byteLength>MAX_IMPORT_BYTES)throw Error(t("error.importSize"));
      if(bytes.byteLength!==file.size)throw Error(t("error.importEncoding"));
      let raw;
      try {raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}
      catch {throw Error(t("error.importEncoding"));}
      assertDraftScope(ref,snapshot);
      stageLines(raw,ref,snapshot);
    }
    catch (err) { if (sameSession(ref)) error(err); }
    finally { clearTimeout(timeout);operationControllers.delete(controller);if(sameSession(ref))setBusy(false); }
  }
  async function publish() {
    if (busy()) return;
    const ref = scopeRef();
    if (!ref?.connected || !sameSession(ref)) return;
    const store = draftStore();
    if (!store.ready()) return;
    const initial=readDraftState(store);
    const rows=initial.rows;
    if (!rows.length) return;
    const initialAdmission=initial.receipt;
    if (initialAdmission && (initialAdmission.sessionID!==ref.id || initialAdmission.text!==rows[0])) {
      error(new Error(t("resolveMismatchedAdmission")));
      return;
    }
    const selectedLimit=sendLimit.value;
    const limit=selectedLimit==="all"?rows.length:Math.min(rows.length,Number(selectedLimit));
    if(!Number.isSafeInteger(limit)||limit<1)return;
    const label=limit===rows.length?t("sendAll"):t("sendBatch",{count:limit});
    setStopSending(false);setBusy(true);
    let sent = 0, confirmed = 0;
    try {
      const ok = await ctx.dialogs.confirm({
      title: label,
      description: `${limit} / ${rows.length} → ${ref.id}. ${t("sendSafety")}${admission() ? "\n" + t("retryAdmission") : ""}`,
      confirm: label,
    });
      if (!ok || !sameSession(ref)) return;
      setPublishProgress({sent:0,total:limit});
      while (sent < limit && !stopSending()) {
        // Do not accidentally send into a different routed session.
        if (!sameSession(ref)) throw new Error(t("error.sessionChanged"));
        const currentRows=readDraftState(store).rows;
        if (!store.ready() || !sameRows(rows.slice(sent),currentRows)) throw new Error(t("error.draftsChanged"));

        let receipt, retrying=false;
        mutateDrafts(ref, store, currentRows, draft => {
          // Reject another sender's receipt created after this batch was confirmed.
          if(!sameAdmissionReceipt(draft.admission,sent===0?initialAdmission:undefined))throw new Error(t("error.draftsChanged"));
          retrying=!!draft.admission;
          receipt = reserveQueueMessage(draft.admission, ref.id, currentRows[0]);
          // Keep the operation identity detached from the mutable persisted value.
          draft.admission = {...receipt};
        });
        // GUI writes are live-synchronous when ready, but the host persists
        // them asynchronously. This reduces duplicate retries; it cannot
        // promise crash-proof exactly-once delivery.
        if (!sameSession(ref) || !sameAdmissionReceipt(store.value?.admission,receipt)) throw new Error(t("error.admissionPending"));

        let found=false;
        if(retrying){
          const result=await nativeRequest(10000,signal=>findQueueAdmission(ref.client,receipt,{signal}),ref);
          if(!sameSession(ref)||!sameAdmissionReceipt(store.value?.admission,receipt))throw new Error(t("error.sessionChanged"));
          found=result!=="missing";
          if(!found){
            if(stopSending())break;
            const retry=await ctx.dialogs.confirm({title:t("retryMissingTitle"),description:receipt.id+"\n"+t("retryMissingHelp"),confirm:t("sendAll"),danger:true});
            if(!retry)return;
            if(stopSending())break;
            if(!sameSession(ref)||!sameAdmissionReceipt(store.value?.admission,receipt)||!sameRows(currentRows,current()))throw new Error(t("error.draftsChanged"));
            found=(await nativeRequest(10000,signal=>findQueueAdmission(ref.client,receipt,{signal}),ref))!=="missing";
          }
        }
        if(!sameSession(ref)||!sameAdmissionReceipt(store.value?.admission,receipt)||!sameRows(currentRows,current()))throw new Error(t("error.draftsChanged"));
        if(!found){
          if(stopSending())break;
          const outcome=await confirmQueueSubmission({
            reservation:receipt,
            stillCurrent:()=>{
              try {return sameSession(ref)&&store.ready()&&sameAdmissionReceipt(store.value?.admission,receipt)&&sameRows(currentRows,current());}
              catch{return false;}
            },
            submit:()=>nativeRequest(20000,signal=>{
              if(stopSending())return CANCEL_NOT_STARTED;
              if(!sameAdmissionReceipt(store.value?.admission,receipt)||!sameRows(currentRows,current()))throw new Error(t("error.draftsChanged"));
              return ref.client.session.prompt({sessionID:ref.id,id:receipt.id,text:receipt.text,delivery:"queue",metadata:{opencode_queue_manager_admission:receipt.id}},{signal});
            },ref),
            lookup:saved=>nativeRequest(10000,signal=>findQueueAdmission(ref.client,saved,{signal}),ref),
          });
          if(outcome==="not-started")break;
        }
        confirmed += 1;
        if (!sameSession(ref)) throw new Error(t("error.sessionChanged"));
        mutateDrafts(ref,store,currentRows,draft=>{
          if(!sameAdmissionReceipt(draft.admission,receipt)) throw new Error(t("error.draftsChanged"));
          draft.items=currentRows.slice(1); delete draft.admission;
        });
        if(!sameSession(ref)||store.value?.admission||!sameRows(currentRows.slice(1),current()))throw new Error(t("error.draftsChanged"));
        sent += 1;
        setPublishProgress({sent,total:limit});
      }
      if (sameSession(ref)) { clearSelection(); notice(sent<limit?t("sendingStopped",{sent,total:limit}):t("publishCheckpoint",{confirmed,processed:sent})); }
    } catch (err) { if (!disposed && sameSession(ref)) error(new Error(t("publishCheckpoint",{confirmed,processed:sent})+" "+errorMessage(err))); }
    finally { if(sameSession(ref)){setPublishProgress(undefined);setStopSending(false);setBusy(false);await refreshInbox(ref,true);} }
  }

  async function edit(index) {
    const ref = scopeRef();
    if (busy() || !sameSession(ref)) return;
    const snapshot = current();
    const old = snapshot[index];
    if (old === undefined) return;
    setBusy(true);
    try {
      const text = await ctx.dialogs.prompt({ title: `#${index + 1} · ${t("edit")}`, value: old, submit: t("save") });
      if (!text?.trim()) return;
      assertDraftScope(ref, snapshot);
      const rows = current();
    if (rows[index] !== old) return error(new Error(t("error.listChanged")));
      rows[index] = text.trim();
      save(rows);
    } catch (err) { if (sameSession(ref)) error(err); }
    finally { if(sameSession(ref))setBusy(false); }
  }
  // Publish has no native reorder API: only staged drafts may move.
  function commitOrder(result) {
    if (busy() || !result.changed) return;
    try {
      batch(()=>{
        save(result.items);
        // The resulting indices belong to this exact local reorder; preserve
        // them while still clearing selection on unrelated external edits.
        lastDraftRows=[...result.items];
        setSelected(result.selected);
        if (search()) { setSearch(""); searchBox.value = ""; }
        setPage(Math.floor((result.selected[0] ?? 0) / PER_PAGE));
      });
    } catch (err) { error(err); }
  }
  function reorder(index, target) {
    const rows = current();
    if (busy() || index < 0 || index >= rows.length || target < 0 || target >= rows.length) return;
    commitOrder(dropSelected(rows, [index], target, target > index ? "after" : "before"));
  }
  function selectedOrder(mode) {
    if (busy()) return;
    const rows = current();
    const selection = selected();
    const result = mode === "up" || mode === "down"
      ? shiftSelected(rows, selection, mode)
      : moveSelectedToEdge(rows, selection, mode);
    commitOrder(result);
  }
  function clearDropMarker() {
    if (highlightedDrop) {
      highlightedDrop.classList?.remove("oqm-drop-before", "oqm-drop-after");
      highlightedDrop = null;
    }
  }
  function dragPlacement(event, item) {
    const rect = item.getBoundingClientRect?.();
    return rect && Number.isFinite(event.clientY)
      && event.clientY >= rect.top + rect.height / 2 ? "after" : "before";
  }
  function prepareDrag(event, index) {
    if (busy()) { event.preventDefault(); return; }
    const rows = current();
    const selection = selected().includes(index) ? selected() : [index];
    dragged = { selection, rows, ref: scopeRef() };
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", "queue-manager-drafts");
    }
  }
  function finishDrag() { dragged = null; clearDropMarker(); }
  function previewDrop(event, item) {
    if (!dragged || busy()) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    const placement = dragPlacement(event, item);
    if (highlightedDrop !== item) clearDropMarker();
    highlightedDrop = item;
    item.classList?.toggle("oqm-drop-before", placement === "before");
    item.classList?.toggle("oqm-drop-after", placement === "after");
  }
  function dropOn(event, index, item) {
    if (!dragged) return;
    event.preventDefault();
    const from = dragged;
    const position = dragPlacement(event, item);
    finishDrag();
    if (busy() || !sameSession(from.ref)) return;
    const rows = current();
    if (rows.length !== from.rows.length || rows.some((value, i) => value !== from.rows[i])) {
      error(new Error(t("error.dragChanged")));
      return;
    }
    commitOrder(dropSelected(rows, from.selection, index, position));
  }
  async function deleteSelected() {
    const ref = scopeRef();
    if (busy() || !sameSession(ref)) return;
    const snapshot = current();
    const ids = [...selected()];
    if (!ids.length) return;
    setBusy(true);
    try {
      const ok = await ctx.dialogs.confirm({
      title: t("deleteSelected"), description: `${ids.length}. ${t("deleteSafety")}`,
      confirm: t("deleteSelected"), danger: true,
    });
      if (!ok) return;
      assertDraftScope(ref, snapshot);
      const keep = new Set(ids);
      save(snapshot.filter((_, i) => !keep.has(i)));
      if (sameSession(ref)) clearSelection();
    } catch (err) { if (sameSession(ref)) error(err); }
    finally { if(sameSession(ref))setBusy(false); }
  }
  async function clearAll() {
    const ref = scopeRef();
    const snapshot = current();
    if (busy() || !sameSession(ref) || !snapshot.length) return;
    setBusy(true);
    try {
      const ok = await ctx.dialogs.confirm({
      title: t("clearAll"), description: `${current().length}. ${t("clearSafety")}`,
      confirm: t("clearAll"), danger: true,
    });
      if (!ok) return;
      assertDraftScope(ref, snapshot);
      save([]);
      if (sameSession(ref)) clearSelection();
    } catch (err) { if (sameSession(ref)) error(err); }
    finally { if(sameSession(ref))setBusy(false); }
  }
  async function cancelNative(all = false) {
    if (busy() || loading() || !nativeReady()) return;
    const ref = scopeRef();
    if (!ref?.connected || !sameSession(ref)) return;
    const selectedSet = new Set(pendingSelected());
    const items = snapshotCancelablePrompts(native().filter(item=>all||selectedSet.has(item.id)));
    if (!items.length) return;
    setStopSending(false);setBusy(true);
    let removed = 0;
    try {
      const ok = await ctx.dialogs.confirm({
      title: t(all ? "cancelAll" : "cancelSelected"),
      description: `${items.length}. ${t("cancelSafety")}`,
      confirm: t(all ? "cancelAll" : "cancelSelected"), danger: true,
    });
      if (!ok) return;
      if (!sameSession(ref)) throw new Error(t("error.sessionChanged"));
      setPublishProgress({kind:"cancel",sent:0,total:items.length,acknowledged:0,skipped:0});
      const outcome=await cancelConfirmedPrompts({
        items,sessionID:ref.id,
        list:()=>nativeRequest(10000,signal=>ref.client.session.inbox.list({sessionID:ref.id},{signal}),ref),
        cancel:item=>nativeRequest(20000,signal=>{
          if(stopSending())return CANCEL_NOT_STARTED;
          return ref.client.session.inbox.cancel({sessionID:ref.id,inboxID:item.id},{signal});
        },ref),
        shouldContinue:()=>sameSession(ref)&&!stopSending(),
        onProgress:progress=>{
          removed=progress.acknowledged;
          if(sameSession(ref))setPublishProgress({kind:"cancel",sent:progress.processed,total:progress.total,acknowledged:removed,skipped:progress.skipped});
        }
      });
      if (sameSession(ref)) notice(t("cancelSummary",{count:outcome.acknowledged,skipped:outcome.skipped,remaining:outcome.total-outcome.processed}));
    } catch (err) { if (sameSession(ref)) error(new Error(t("cancelPartial",{count:removed})+" "+errorMessage(err))); }
    finally { if(sameSession(ref)){setPublishProgress(undefined);setStopSending(false);setBusy(false);setPendingSelected([]);await refreshInbox(ref,true);} }
  }

  const root = element("div", "oqm-root");
  const heading = element("div", "oqm-title");
  heading.append(element("strong", "", "Queue Manager"));
  const countLabel = element("span", "oqm-sub");
  heading.append(countLabel);
  root.append(heading);
  const languageBar = element("div", "oqm-row oqm-language");
  const languageLabel = localize(element("label", "oqm-sub"), "language");
  const languageSelect = element("select", "oqm-locale");
  languageSelect.setAttribute("aria-label", t("language"));
  for (const entry of LANGUAGE_OPTIONS) {
    const option = element("option", "", entry.name);
    option.value = entry.code;
    languageSelect.append(option);
  }
  languageSelect.value = languageChoice();
  languageSelect.addEventListener("change", () => {
    if (!LANGUAGE_OPTIONS.some(({ code }) => code === languageSelect.value)) return;
    preferences.set({ locale: languageSelect.value });
  });
  languageBar.append(languageLabel, languageSelect);
  root.append(languageBar);
  root.append(localize(element("div", "oqm-sub"), "subtitle"));
  const feature = element("details", "oqm-feature");
  const featureTitle = localize(element("summary"), "featureTitle");
  const featureBody = localize(element("p", "oqm-sub"), "featureBody");
  feature.append(featureTitle, featureBody);
  root.append(feature);
  const tabs = element("div", "oqm-row");
  const draftTab = langButton("drafts", () => setSection("draft"), "oqm-tab");
  const nativeTab = langButton("native", () => { setSection("native"); void refreshInbox(); }, "oqm-tab");
  tabs.append(draftTab, nativeTab); root.append(tabs);

  const repeatSection = element("div", "oqm-section");
  repeatSection.append(localize(element("div", "oqm-sub"), "repeat"));
  const repeatRow = element("div", "oqm-row");
  const count = input("number", "", "oqm-number"); count.min = "1"; count.max = "500"; count.step = "1"; count.value = "100"; localize(count, "count", "title"); localize(count, "count", "ariaLabel");
  repeatRow.append(count);
  for (const n of [10, 25, 50, 100, 200]) repeatRow.append(button(String(n), () => { count.value = String(n); }));
  repeatSection.append(repeatRow);
  const content = element("textarea"); content.value = t("samplePrompt"); localize(content, "prompt", "ariaLabel");
  repeatSection.append(content);
  repeatSection.append(langButton("addDraft", stageRepeated, "oqm-primary"));
  const pasteSection = element("div", "oqm-section");
  pasteSection.append(localize(element("div", "oqm-sub"), "import"));
  const pasted = element("textarea");
  const translatedExamples = () => t("exampleLines").split("; ").join("\n");
  pasted.placeholder = translatedExamples();
  localized.push(() => { pasted.placeholder = translatedExamples(); });
  localize(pasted, "import", "ariaLabel");
  pasteSection.append(pasted);
  const pasteActions = element("div", "oqm-row");
  pasteActions.append(langButton("addLines", () => { void addLines(pasted.value); }));
  const fileInput = input("file", "", ""); fileInput.accept = ".txt,text/plain"; fileInput.setAttribute("aria-label", "TXT dosyası seç");
  localize(fileInput, "file", "ariaLabel");
  // A native file chooser may outlive the route that opened it. Capture
  // scope at activation, not when a late change event returns its file.
  let filePickerOwner;
  fileInput.addEventListener("click",event=>{
    const ref=scopeRef();
    if(fileInput.disabled||busy()||!sameSession(ref)) {
      filePickerOwner=undefined;
      event.preventDefault();
      return;
    }
    filePickerOwner=ref;
  });
  fileInput.addEventListener("cancel",()=>{filePickerOwner=undefined;});
  fileInput.addEventListener("change",()=>{
    const ref=filePickerOwner;
    filePickerOwner=undefined;
    const file=fileInput.files?.[0];
    fileInput.value="";
    if(sameSession(ref))void runFile(file,ref);
  });
  fileInput.addEventListener("dragover",event=>event.preventDefault());
  fileInput.addEventListener("drop",event=>{
    event.preventDefault();
    const ref=scopeRef();
    if(fileInput.disabled||busy()||!sameSession(ref))return;
    filePickerOwner=undefined;
    const files=event.dataTransfer?.files;
    if(files?.length!==1)return;
    void runFile(files[0],ref);
  });
  pasteActions.append(fileInput); pasteSection.append(pasteActions);

  const listSection = element("div", "oqm-section");
  const tools = element("div", "oqm-row");
  const searchBox = input("search", "", "oqm-search"); localize(searchBox, "search", "placeholder");
  searchBox.addEventListener("input", () => { setSearch(searchBox.value); setPage(0); });
  tools.append(searchBox);
  tools.append(button("A-Z", () => { if (!busy() && !admission()) { save(current().sort((a,b) => a.localeCompare(b, language()))); clearSelection(); } }));
  tools.append(button("Z-A", () => { if (!busy() && !admission()) { save(current().sort((a,b) => b.localeCompare(a, language()))); clearSelection(); } }));
  tools.append(langButton("reverse", () => { if (!busy() && !admission()) { save(current().reverse()); clearSelection(); } }));
  listSection.append(tools);
  const selectTools = element("div", "oqm-row");
  const selectCount = element("span", "oqm-sub oqm-flex");
  selectTools.append(selectCount);
  selectTools.append(langButton("selectMatches", () => {
    const indices = current().map((text,i) => ({text,i})).filter(({text}) => text.toLocaleLowerCase(language()).includes(search().toLocaleLowerCase(language()))).map(({i}) => i);
    setSelected(indices);
  }));
  selectTools.append(langButton("selectPage", () => {
    if (busy()) return;
    const query = search().toLocaleLowerCase(language());
    const found = current().map((text, index) => ({ text, index })).filter(({text}) => text.toLocaleLowerCase(language()).includes(query));
    const lastPage = Math.max(0, Math.ceil(found.length / PER_PAGE) - 1);
    const offset = Math.max(0, Math.min(page(), lastPage)) * PER_PAGE;
    const visible = found.slice(offset, offset + PER_PAGE).map(({ index }) => index);
    setSelected((was) => [...new Set([...was, ...visible])]);
  }));
  selectTools.append(langButton("selectAll", () => { if (!busy()) setSelected(current().map((_, i) => i)); }));
  selectTools.append(langButton("clearSelection", () => setSelected([])));
  selectTools.append(langButton("deleteSelected", deleteSelected, "oqm-danger"));
  listSection.append(selectTools);
  const bulk = element("div", "oqm-row oqm-bulk-actions");
  const bulkButtons = [
    langButton("moveUp", () => selectedOrder("up")),
    langButton("moveDown", () => selectedOrder("down")),
    langButton("moveStart", () => selectedOrder("start")),
    langButton("moveEnd", () => selectedOrder("end")),
  ];
  bulk.append(...bulkButtons);
  listSection.append(bulk);
  listSection.append(localize(element("div", "oqm-sub"), "dragHelp"));
  const draftList = element("div", "oqm-list"); draftList.setAttribute("role", "list"); listSection.append(draftList);
  const paging = element("div", "oqm-row");
  paging.append(langButton("previous", () => setPage(Math.max(0, page() - 1))));
  const pageLabel = element("span", "oqm-sub oqm-flex"); paging.append(pageLabel);
  paging.append(langButton("next", () => setPage(page() + 1))); listSection.append(paging);
  const bottom = element("div", "oqm-row");
  bottom.append(langButton("clearAll", clearAll, "oqm-danger"));
  const sendButton=button(t("sendAll"),publish,"oqm-primary");
  const sendLimit=element("select");localize(sendLimit,"sendLimit","ariaLabel");
  const limitLabel=localize(element("label","oqm-sub"),"sendLimit");
  const allOption=localize(element("option"),"sendLimitAll");allOption.value="all";sendLimit.append(allOption);
  for(const n of [25,50,100,200]){const option=element("option","",String(n));option.value=String(n);sendLimit.append(option);}
  const [batchChoice,setBatchChoice]=createSignal("all");
  sendLimit.value="all";sendLimit.addEventListener("change",()=>setBatchChoice(sendLimit.value));
  bottom.append(limitLabel,sendLimit);
  const verifyButton=langButton("verifyAdmission",verifyUncertain);
  const keepDraftButton=langButton("keepDraftUnlock",keepDraftAndUnlock);
  const resolveButton=langButton("resolveAdmission",discardUncertain,"oqm-danger");
  bottom.append(sendButton,verifyButton,keepDraftButton,resolveButton); listSection.append(bottom);
  const admissionBanner=element("p","oqm-sub"); listSection.append(admissionBanner);

  const nativeSection = element("div", "oqm-section");
  nativeSection.append(localize(element("div", "oqm-sub"), "nativeHelp"));
  const nativeActions = element("div", "oqm-row");
  nativeActions.append(langButton("refresh", () => refreshInbox(undefined, true)));
  const cancelSelectedButton=langButton("cancelSelected", () => cancelNative(false), "oqm-danger");
  const cancelAllButton=langButton("cancelAll", () => cancelNative(true), "oqm-danger");
  nativeActions.append(cancelSelectedButton,cancelAllButton);
  nativeSection.append(nativeActions);
  const nativeFreshness=element("p","oqm-sub");nativeFreshness.setAttribute("role","status");nativeSection.append(nativeFreshness);
  const nativeTools=element("div","oqm-row");
  const nativeSearchBox=input("search","","oqm-search");localize(nativeSearchBox,"search","placeholder");localize(nativeSearchBox,"search","ariaLabel");
  nativeSearchBox.addEventListener("input",()=>{setNativeSearch(nativeSearchBox.value);setNativePage(0);});
  nativeTools.append(nativeSearchBox);
  const selectNativePage=langButton("selectPage",()=>{
    if(busy()||loading()||!nativeReady())return;
    const matches=nativeMatches(),page=Math.min(nativePage(),Math.max(0,Math.ceil(matches.length/PER_PAGE)-1));
    const ids=matches.slice(page*PER_PAGE,(page+1)*PER_PAGE).map(({row})=>row).filter(isCancelableUserPrompt).map(row=>row.id);
    setPendingSelected(was=>[...new Set([...was,...ids])]);
  });
  const clearNativeSelection=langButton("clearSelection",()=>setPendingSelected([]));
  nativeTools.append(selectNativePage,clearNativeSelection);nativeSection.append(nativeTools);
  const nativeCount=element("p","oqm-sub");nativeSection.append(nativeCount);
  const nativeList = element("div", "oqm-list"); nativeSection.append(nativeList);
  const nativePaging=element("div","oqm-row"),nativePageLabel=element("span","oqm-sub oqm-flex");
  const nativePrevious=langButton("previous",()=>setNativePage(Math.max(0,nativePage()-1)));
  const nativeNext=langButton("next",()=>setNativePage(Math.min(nativePage()+1,Math.max(0,Math.ceil(nativeMatches().length/PER_PAGE)-1))));
  nativePaging.append(nativePrevious,nativePageLabel,nativeNext);nativeSection.append(nativePaging);

  root.append(repeatSection, pasteSection, listSection, nativeSection);
  const statusLabel = element("div", "oqm-status"); statusLabel.setAttribute("role", "status");
  const publishingRow=element("div","oqm-section");
  const sendingLabel=element("p","oqm-sub");sendingLabel.setAttribute("role","status");
  const sendingBar=element("progress");sendingBar.style.width="100%";
  const stopButton=langButton("stopSending",()=>setStopSending(true),"oqm-danger");
  publishingRow.append(sendingLabel,sendingBar,stopButton);root.append(publishingRow,statusLabel);
  createEffect(()=>{
    const progress=publishProgress(),stopping=stopSending();
    publishingRow.hidden=!progress;
    stopButton.disabled=!progress||stopping;
    if(progress){
      sendingBar.max=progress.total;sendingBar.value=progress.sent;
      const canceling=progress.kind==="cancel";
      const progressText=t(canceling?"cancelProgress":"sendingProgress",{sent:progress.sent,total:progress.total,count:progress.acknowledged??0,skipped:progress.skipped??0,remaining:progress.total-progress.sent});
      stopButton.textContent=t(canceling?"stopCancelling":"stopSending");
      sendingBar.setAttribute("aria-label",progressText);
      sendingLabel.textContent=stopping?t(canceling?"stoppingCancel":"stoppingSend"):progressText;
    }
  });

  // Reactivity only touches the changing sections; inputs never lose focus.
  createEffect(() => {
    const active = section();
    draftTab.setAttribute("aria-selected", String(active === "draft"));
    nativeTab.setAttribute("aria-selected", String(active === "native"));
    repeatSection.hidden = active !== "draft";
    pasteSection.hidden = active !== "draft";
    listSection.hidden = active !== "draft";
    nativeSection.hidden = active !== "native";
  });
  createEffect(() => {
    const ready=draftStore().ready();
    let snapshot, invalid=false;
    if (ready) {
      try { snapshot=readDraftState(); } catch { invalid=true; }
    }
    const rows=snapshot?.rows ?? [];
    const unavailable=!ready||invalid;
    // Keep native queue controls usable even when the local draft store is
    // corrupt. Only the draft entry/edit/publish controls become unavailable.
    const draftLocked=unavailable||!!snapshot?.receipt||busy();
    repeatSection.inert=draftLocked;
    pasteSection.inert=draftLocked;
    fileInput.disabled=draftLocked;
    tools.inert=draftLocked;
    selectTools.inert=draftLocked;
    // Index selections must not survive an externally replaced/reordered list.
    const changed=lastDraftRows&&!sameRows(lastDraftRows,rows);
    lastDraftRows=rows;
    if(changed)setSelected([]);
    const query = search().toLocaleLowerCase(language());
    const all = rows.map((text, index) => ({ text, index })).filter(({text}) => text.toLocaleLowerCase(language()).includes(query));
    const pages = Math.max(1, Math.ceil(all.length / PER_PAGE));
    const pageIndex = Math.max(0, Math.min(page(), pages - 1));
    const visible = all.slice(pageIndex * PER_PAGE, (pageIndex + 1) * PER_PAGE);
    const chosen = new Set(selected());
    const pendingReceipt=snapshot?.receipt;
    const scope=scopeRef();
    const mismatch=!!pendingReceipt&&(pendingReceipt.sessionID!==scope?.id||pendingReceipt.text!==rows[0]);
    const isBusy = busy() || !!pendingReceipt || unavailable;
    verifyButton.hidden=!pendingReceipt;
    verifyButton.disabled=busy()||unavailable||!scope?.connected||pendingReceipt?.sessionID!==scope?.id;
    keepDraftButton.hidden=!pendingReceipt||pendingReceipt.sessionID!==scopeRef()?.id||pendingReceipt.text!==rows[0];
    keepDraftButton.disabled=busy()||unavailable||!scopeRef()?.connected;
    resolveButton.hidden=!pendingReceipt;
    resolveButton.disabled=busy()||unavailable;
    sendButton.disabled=busy() || unavailable || mismatch || !rows.length || !scope?.connected;
    sendLimit.disabled=busy()||unavailable||mismatch;
    const limit=batchChoice()==="all"?rows.length:Math.min(rows.length,Number(batchChoice()));
    sendButton.textContent=limit>=rows.length?t("sendAll"):t("sendBatch",{count:limit});
    admissionBanner.hidden=!pendingReceipt;
    admissionBanner.textContent=pendingReceipt ? t(mismatch?"resolveMismatchedAdmission":"retryAdmission")+" "+pendingReceipt.id : "";
    countLabel.textContent = `${unavailable?"?":rows.length} ${t("draftWord")} / ${nativeReady()?native().length:"?"} ${t("pendingWord")}`;
    selectCount.textContent = `${chosen.size} ${t("selectedWord")} / ${all.length} ${t("matchedWord")}`;
    for (const action of bulkButtons) action.disabled = isBusy || chosen.size === 0;
    pageLabel.textContent = `${pageIndex + 1}/${pages} ${t("pageWord")}`;
    wipe(draftList);
    if (invalid) draftList.append(element("div", "oqm-item oqm-muted", t("error.draftsInvalid")));
    else if (!ready) draftList.append(element("div", "oqm-item oqm-muted", t("loadingDraft")));
    else if (!visible.length) draftList.append(element("div", "oqm-item oqm-muted", t("emptyDraft")));
    const renderedScope=scopeRef();
    for (const row of visible) {
      const freshRow=()=>{ try { return sameSession(renderedScope)&&sameRows(rows,current())&&!busy()&&!admission(); } catch { return false; } };
      const item = element("div", "oqm-item");
      item.setAttribute("role", "listitem");
      item.setAttribute("aria-selected", String(chosen.has(row.index)));
      item.addEventListener("dragover", (event) => {if(freshRow())previewDrop(event,item);});
      item.addEventListener("drop", (event) => {if(freshRow())dropOn(event,row.index,item);});
      item.addEventListener("dragleave", () => { if (highlightedDrop === item) clearDropMarker(); });
      const check = input("checkbox", "", ""); check.checked = chosen.has(row.index); check.disabled = isBusy;
      check.setAttribute("aria-label", `#${row.index + 1} ${t("selectedWord")}`);
      check.addEventListener("change", () => {if(freshRow())setSelected((was) => check.checked ? [...new Set([...was,row.index])] : was.filter((i) => i !== row.index));});
      const handle = button("⠿", () => {}, "oqm-drag-handle");
      handle.title = t("dragHelp");
      handle.setAttribute("aria-label", `#${row.index + 1} ${t("drag")}: Alt+↑/↓/Home/End`);
      handle.draggable = !isBusy;
      handle.disabled = isBusy;
      handle.addEventListener("dragstart", (event) => {if(freshRow())prepareDrag(event,row.index);else event.preventDefault();});
      handle.addEventListener("dragend", finishDrag);
      handle.addEventListener("keydown", (event) => {
        if (!freshRow() || !event.altKey) return;
        const mode = event.key === "ArrowUp" ? "up" : event.key === "ArrowDown" ? "down"
          : event.key === "Home" ? "start" : event.key === "End" ? "end" : null;
        if (!mode) return;
        event.preventDefault();
        const selection = selected().includes(row.index) ? selected() : [row.index];
        const rows = current();
        commitOrder(mode === "up" || mode === "down"
          ? shiftSelected(rows, selection, mode)
          : moveSelectedToEdge(rows, selection, mode));
      });
      item.append(check, handle, element("span", "oqm-index", String(row.index + 1).padStart(3,"0")));
      const msg = element("div", "oqm-content", summary(row.text, 600)); item.append(msg);
      const actions = element("div", "oqm-row");
      const up = button("↑", () => {if(freshRow())reorder(row.index, row.index - 1);}); up.title = t("singleUp"); up.disabled = isBusy || row.index === 0;
      const down = button("↓", () => {if(freshRow())reorder(row.index, row.index + 1);}); down.title = t("singleDown"); down.disabled = isBusy || row.index === rows.length - 1;
      const editBtn = button(t("edit"), () => {if(freshRow())return edit(row.index);}); editBtn.disabled = isBusy;
      const duplicate = button("+", () => {
        if (busy()||!freshRow()) return;
        const now = current();
        now.splice(row.index + 1, 0, row.text);
        try { save(now); clearSelection(); } catch(err) { error(err); }
      }); duplicate.title = t("duplicate"); duplicate.disabled = isBusy;
      const top = button("⇡", () => {if(freshRow())reorder(row.index, 0);}); top.title = t("singleTop"); top.disabled = isBusy || row.index === 0;
      const end = button("⇣", () => {if(freshRow())reorder(row.index, rows.length - 1);}); end.title = t("singleEnd"); end.disabled = isBusy || row.index === rows.length - 1;
      actions.append(up, down, top, end, editBtn, duplicate); item.append(actions); draftList.append(item);
    }
  });
  createEffect(() => {
    const rows = native(); const chosen = new Set(pendingSelected());
    const ready=nativeReady(),refreshing=loading(),matches=nativeMatches();
    const isBusy = busy()||refreshing||!ready;
    const pages=Math.max(1,Math.ceil(matches.length/PER_PAGE)),pageIndex=Math.min(nativePage(),pages-1);
    const visible=matches.slice(pageIndex*PER_PAGE,(pageIndex+1)*PER_PAGE);
    nativeFreshness.textContent=nativeError()?t("nativeUnavailable"):refreshing?t("loadingNative"):ready?t("nativeUpdated",{time:new Date(nativeCheckedAt()).toLocaleTimeString(language())}):t("nativeUnknown");
    nativeCount.textContent=t("nativeMatches",{shown:matches.length,total:rows.length,selected:chosen.size});
    nativePageLabel.textContent=(pageIndex+1)+"/"+pages+" "+t("pageWord");
    nativePrevious.disabled=pageIndex===0;nativeNext.disabled=pageIndex+1>=pages;
    cancelSelectedButton.disabled=isBusy||!chosen.size;
    cancelAllButton.disabled=isBusy||!rows.some(isCancelableUserPrompt);
    selectNativePage.disabled=isBusy||!visible.some(({row})=>isCancelableUserPrompt(row));
    clearNativeSelection.disabled=!chosen.size;
    wipe(nativeList);
    if (!visible.length) nativeList.append(element("div","oqm-item oqm-muted",refreshing?t("loadingNative"):!ready?t("nativeUnknown"):rows.length?t("emptyDraft"):t("emptyNative")));
    const renderedScope=scopeRef();
    visible.forEach(({row,index:i}) => {
      const item = element("div", "oqm-item");
      if (isCancelableUserPrompt(row)) {
        const check = input("checkbox", "", ""); check.checked = chosen.has(row.id); check.disabled = isBusy;
        check.setAttribute("aria-label", `${t("native")} #${i + 1} ${t("selectedWord")}`);
        const expected=snapshotCancelablePrompts([row])[0];
        check.addEventListener("change", () => {
          if (!sameSession(renderedScope)||!nativeReady()||loading()||busy()||!expected||
              !sameCancelablePrompt(expected,native().find(item=>item.id===row.id))) return;
          setPendingSelected(was=>check.checked?[...new Set([...was,row.id])]:was.filter(id=>id!==row.id));
        });
        item.append(check);
      }
      item.append(element("span", "oqm-index", String(i + 1).padStart(3, "0")));
      item.append(element("span", "oqm-content", `${summary(asMessage(row), 600)}\n${row.type} · ${row.delivery ?? ""}${isCancelableUserPrompt(row)?"":" · "+t("nativeProtected")}`));
      nativeList.append(item);
    });
  });
  createEffect(() => { statusLabel.textContent = status(); });
  // Follow OpenCode's locale in Auto mode; a user choice overrides it and is persisted.
  createEffect(() => {
    const code = language();
    root.setAttribute("lang", code);
    root.setAttribute("dir", isRtl(code) ? "rtl" : "ltr");
    languageSelect.value = languageChoice();
    languageSelect.setAttribute("aria-label", t("language"));
    for (const update of localized) update();
  });
  createEffect(() => {
    scopeEpoch++;
    filePickerOwner=undefined;
    fileInput.value="";
    abortOperations();
    inboxController?.abort(); inboxController = undefined;
    const ref = scopeRef();
    token++;
    lastDraftRows=undefined;
    setSelected([]); setPendingSelected([]); setNative([]); setPage(0); setStatus(""); setLoading(false);
    setNativeReady(false);setNativeError(false);setNativeCheckedAt(0);setNativeSearch("");setNativePage(0);nativeSearchBox.value="";
    // Old dialog/native callbacks retain their captured epoch. Unlock the
    // new scope now; their finally blocks must not clear its busy state.
    setBusy(false);setStopSending(false);setPublishProgress(undefined);
    finishDrag();
    if (ref?.connected) void refreshInbox(ref);
  });
  const timer = setInterval(() => { if (!document.hidden && !busy() && section() === "native") void refreshInbox(); }, 6000);
  const onVisibility=()=>{if(!document.hidden&&!busy()&&section()==="native")void refreshInbox();};
  document.addEventListener("visibilitychange",onVisibility);
  onCleanup(() => { disposed = true; clearInterval(timer); document.removeEventListener("visibilitychange",onVisibility); token++; scopeEpoch++; abortOperations(); inboxController?.abort(); inboxController = undefined; finishDrag(); });
  return root;
}

const definition = Plugin.define({
  i18n: MESSAGES,
  setup(ctx) {
    const tab = { id: "main", get title() { return ctx.t("panel.title"); }, closable: "compact", fallback: true };
    ctx.add(Style, css);
    ctx.add(Panel, {
      id: "main",
      region: "side",
      mobile: { get title() { return ctx.t("panel.title"); }, kind: "menu", icon: "list-ordered", order: 45 },
      list: (input) => input.open.includes("main") ? [tab] : [],
      render: (props) => QueueView(ctx, props),
    });
    // Keep the launcher visible even before the first session is selected.
    // An "enabled: false" command disappears from both palette and / menu.
    const openManager = () => {
      const session = ctx.sessions.current();
      if (!session) {
        ctx.toast.show({
          title: ctx.t("panel.title"),
          description: ctx.t("noSession"),
          variant: "info",
        });
        return;
      }
      ctx.layout.open(`${ctx.id}:main`, session);
    };
    ctx.add(Command, () => ({
      id: "open",
      title: ctx.t("command.open"),
      keywords: "queue manager qm devam et 100 200 sıra liste kuyruk",
      group: "Queue Manager",
      section: "session",
      slash: { name: "qm" },
      featured: true,
      run: openManager,
    }));
    ctx.add(MenuItem, () => {
      const session = ctx.sessions.current();
      return {
        menu: "session.panel",
        id: "open",
        title: ctx.t("panel.title"),
        icon: "list-ordered",
        keybind: `${ctx.id}.open`,
        opened: !!session && ctx.layout.state(`${ctx.id}:main`, session) !== "closed",
        run: openManager,
      };
    });
  },
});

export default definition;
