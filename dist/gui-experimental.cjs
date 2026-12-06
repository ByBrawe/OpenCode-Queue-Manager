// Generated from src by scripts/build-gui-offline.mjs; NOT an official Vite build.
// Keep the official @opencode/plugin/gui/vite build as the release path.
"use strict";

// src/queue-core.mjs
const __oqmCore = (() => {
/**
 * Queue Manager core operations. No OpenCode dependency; deliberately pure.
 * The UI stages edits here and uses the official native Inbox API to publish.
 */
const MAX_BATCH = 500;
const MAX_FILE_LINES = 1000;
const MAX_IMPORT_BYTES = 4 * 1024 * 1024;
const MAX_DRAFT_BYTES = 16 * 1024 * 1024;

/** A malformed persisted draft list is not an empty list or a valid edit.
 * Return a detached snapshot so callers cannot modify store-owned arrays.
 */
function snapshotDraftRows(rows) {
  if (!Array.isArray(rows) || Array.from(rows).some(value=>typeof value!=="string")) {
    throw new Error("Draft storage is invalid; preserve the saved data and inspect the store before editing.");
  }
  return [...rows];
}

function sameDraftRows(expected, actual) {
  return Array.isArray(expected) && Array.isArray(actual) &&
    expected.length===actual.length && Array.from(expected).every((value,index)=>typeof value==="string" && value===actual[index]);
}

/** Bound aggregate UTF-8 draft text (including repeated entries). Old
 * oversized stores remain readable and may be reduced or reordered.
 */
function draftPayloadFits(next, previous = []) {
  if (!Array.isArray(next) || !Array.isArray(previous) ||
      Array.from(next).some(text=>typeof text!=="string") || Array.from(previous).some(text=>typeof text!=="string")) return false;
  const encoder = new TextEncoder();
  const sizes = new Map();
  let bytes = 0;
  for (const text of next) {
    if (typeof text !== "string") return false;
    if (text.length > MAX_DRAFT_BYTES) { bytes = MAX_DRAFT_BYTES + 1; break; }
    let size = sizes.get(text);
    if (size === undefined) { size = encoder.encode(text).byteLength; sizes.set(text,size); }
    bytes += size;
    if (bytes > MAX_DRAFT_BYTES) break;
  }
  if (bytes <= MAX_DRAFT_BYTES) return true;
  // Above the limit, permit a multiset subset of the old list only.
  // No automatic truncation; existing prompts can still be sent or deleted.
  const counts = new Map();
  for (const text of previous) counts.set(text,(counts.get(text)||0)+1);
  for (const text of next) {
    const count=counts.get(text)||0;
    if (!count) return false;
    counts.set(text,count-1);
  }
  return true;
}

function sameAdmissionReceipt(a,b) {
  if (a == null || b == null) return a == null && b == null;
  return validQueueAdmission(a) && validQueueAdmission(b) &&
    a.id===b.id && a.sessionID===b.sessionID && a.text===b.text;
}

function normalizeCount(value, max = MAX_BATCH) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new Error(`Count must be an integer between 1 and ${max}.`);
  }
  return n;
}

function repeatMessage(text, count) {
  const message = String(text ?? "").trim();
  if (!message) throw new Error("Message cannot be blank.");
  return Array(normalizeCount(count)).fill(message);
}

function parseMessageLines(content, max = MAX_FILE_LINES) {
  const raw = String(content ?? "");
  if (raw.length > MAX_IMPORT_BYTES || new TextEncoder().encode(raw).byteLength > MAX_IMPORT_BYTES) {
    throw new Error("Import exceeds the 4 MiB size limit.");
  }
  const lines = raw
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) throw new Error("File contains no non-empty lines.");
  if (lines.length > max) throw new Error(`File has more than ${max} messages.`);
  return lines;
}

function editAt(items, index, text) {
  assertIndex(items, index);
  const message = String(text ?? "").trim();
  if (!message) throw new Error("Message cannot be blank.");
  const next = [...items];
  next[index] = message;
  return next;
}

function deleteAt(items, index) {
  assertIndex(items, index);
  const next = [...items];
  next.splice(index, 1);
  return next;
}

function moveAt(items, from, to) {
  assertIndex(items, from);
  assertIndex(items, to);
  const next = [...items];
  const [entry] = next.splice(from, 1);
  next.splice(to, 0, entry);
  return next;
}

function summarize(text, max = 90) {
  const oneLine = String(text).replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}...` : oneLine;
}

function assertIndex(items, index) {
  if (!Number.isInteger(index) || index < 0 || index >= items.length) {
    throw new RangeError(`Invalid queue index: ${index}`);
  }
}

/** Sequential, fail-fast, checkpointed publish.
 * Failed messages remain in local drafts. A crash after server admission but
 * before local checkpointing may cause a duplicate; see README.
 */
async function flushDrafts({ getNext, accept, dropAccepted }) {
  let sent = 0;
  for (;;) {
    const next = getNext();
    if (next === undefined) return sent;
    await accept(next);
    await dropAccepted(next);
    sent += 1;
  }
}

/** Settle the caller's wait even if a host ignores AbortSignal.
 * Aborting a mutation is not proof that the host did not execute it.
 * @template T
 * @param {AbortSignal} signal
 * @param {() => Promise<T> | T} request
 * @returns {Promise<T>}
 */
async function awaitQueueRequest(signal, request) {
  if (signal.aborted) throw new Error("Native request cancelled or timed out; inspect current state.");
  let onAbort;
  const aborted = new Promise((_,reject) => {
    onAbort = () => reject(new Error("Native request cancelled or timed out; inspect current state."));
  });
  signal.addEventListener("abort",onAbort,{once:true});
  try {
    const response=await Promise.race([
      Promise.resolve().then(() => {
        if (signal.aborted) throw new Error("Native request cancelled or timed out; inspect current state.");
        return request();
      }), aborted,
    ]);
    if (signal.aborted) throw new Error("Native request cancelled or timed out; inspect current state.");
    return response;
  } finally {
    signal.removeEventListener("abort",onAbort);
  }
}

/** Validate the complete native response before exposing cancellation controls.
 * Unknown future item kinds remain visible, but no item from another session
 * or ambiguous duplicate identity may be used as a cancellation target.
 */
function assertNativeInbox(response, sessionID) {
  assertNativeMutationResponse(response);
  const items=Array.isArray(response)?response:response?.data;
  if (!Array.isArray(items)) throw new Error("Invalid native inbox response.");
  const validate=rows=>{
    const ids=new Set();
    for(const item of rows){
      if(!item||typeof item!=="object"||Array.isArray(item)||item.sessionID!==sessionID||
          typeof item.id!=="string"||!item.id||typeof item.type!=="string"||ids.has(item.id)){
        throw new Error("Native inbox contains invalid or ambiguous session items.");
      }
      ids.add(item.id);
    }
  };
  validate(items);
  // Host clients may recycle mutable item references. A UI selection must
  // retain the displayed payload, not track a subsequently mutated object.
  let snapshot;
  try {
    snapshot=typeof globalThis.structuredClone==="function"
      ?globalThis.structuredClone(items):JSON.parse(JSON.stringify(items));
    validate(snapshot);
  } catch {throw new Error("Native inbox snapshot could not be copied safely.");}
  if(snapshot.length!==items.length||snapshot.some((copy,index)=>{
    const original=items[index];
    const cancelable=isCancelableUserPrompt(original);
    return copy.id!==original.id||copy.type!==original.type||copy.delivery!==original.delivery||
      isCancelableUserPrompt(copy)!==cancelable||(cancelable&&!sameCancelablePrompt(original,copy));
  }))throw new Error("Native inbox changed while capturing the displayed snapshot.");
  return snapshot;
}

// Native inbox control must not cancel autonomous Goal/Loop inputs or non-user work.
function isCancelableUserPrompt(item) {
  if (item?.type !== "user" || item.delivery !== "queue") return false;
  if (typeof item.id !== "string" || !item.id || typeof item.sessionID !== "string" || !item.sessionID) return false;
  // OpenCode 2.4.4's enqueued identity includes a numeric creation time.
  // Without it a reused message ID could authorize cancelling a newer item.
  if (!item.time || typeof item.time !== "object" || Array.isArray(item.time) ||
      !Number.isFinite(item.time.created) || item.time.created < 0 || item.time.created > 8.64e15) return false;
  // Older/reconstructed native payloads may omit plugin metadata. Known
  // dedicated Goal/Loop admission ID namespaces are also protected.
  if (/^msg_(?:loop|goalx?)(?:_|$)/i.test(item.id)) return false;
  if (typeof item.payload?.text !== "string") return false;
  return userMetadataAllowed(item.payload.metadata);
}

// Apply the same protection to the inbox and delivered history. A receipt
// marker does not make an autonomous Goal or Automation input ours.
function userMetadataAllowed(metadata) {
  if (metadata != null && (typeof metadata !== "object" || Array.isArray(metadata))) return false;
  // OpenCode 2.4.4's own /goal uses a user prompt for attached files/agents/skills.
  if (metadata?.source === "goal" || (metadata && Object.hasOwn(metadata, "goalID"))) return false;
  // Native Automation inputs carry this host-owned marker in SDK 2.4.4.
  if (metadata && Object.hasOwn(metadata, "automation")) return false;
  return !metadata || !Object.keys(metadata).some((key) => /^opencode_(?:loop|goalx?)(?:_|$)/i.test(key));
}


/** Only cancel an item that still matches the user's confirmed snapshot.
 * A reused ID with a different creation time, changed attachments/text or a newly protected item is not
 * authorization to cancel. Conservative on serialization/shape changes.
 */
function sameCancelablePrompt(expected, live) {
  if (!isCancelableUserPrompt(expected) || !isCancelableUserPrompt(live) ||
      expected.id !== live.id || expected.sessionID !== live.sessionID ||
      expected.time.created !== live.time.created) return false;
  try { return JSON.stringify(expected.payload) === JSON.stringify(live.payload); }
  catch { return false; }
}

/** Capture the confirmed payload rather than a mutable client/store reference. */
function snapshotCancelablePrompts(items) {
  const snapshots=[];
  for (const item of items) {
    if (!isCancelableUserPrompt(item)) continue;
    try {
      const snapshot=JSON.parse(JSON.stringify({id:item.id,sessionID:item.sessionID,type:item.type,delivery:item.delivery,time:{created:item.time.created},payload:item.payload}));
      if (sameCancelablePrompt(snapshot,item)) snapshots.push(snapshot);
    } catch { /* Unserializable work is not a safe cancellation target. */ }
  }
  return snapshots;
}

// A local guard may withdraw a cancellation before its native invocation.
const CANCEL_NOT_STARTED = Symbol("queue-manager-cancel-not-started");

/** Sequential cancellation. Each actual mutation needs its own freshly
 * validated native read. Cached mismatches may only skip a target, never
 * authorize a cancellation. No retry of an uncertain mutation.
 */
async function cancelConfirmedPrompts({items, sessionID, list, cancel, shouldContinue=()=>true, onProgress=()=>{}}) {
  if (!Array.isArray(items)) throw new Error("Invalid confirmed cancellation selection.");
  // Freeze the authorized selection before any host await. A caller may
  // retain and mutate its array or objects while a request is pending.
  const confirmed=snapshotCancelablePrompts(items);
  if(confirmed.length!==items.length)throw new Error("Invalid confirmed cancellation selection.");
  const progress={processed:0,acknowledged:0,skipped:0,total:confirmed.length};
  let live=new Map(),checkedAt=0,refreshed=false;
  const refresh=async()=>{
    const rows=assertNativeInbox(await list(),sessionID);
    live=new Map(rows.filter(isCancelableUserPrompt).map(row=>[row.id,row]));
    checkedAt=Date.now();
    refreshed=true;
  };
  const ids=new Set();
  for (const item of confirmed) {
    if (!isCancelableUserPrompt(item) || item.sessionID!==sessionID ||
        typeof item.id!=="string" || !item.id || ids.has(item.id)) throw new Error("Invalid confirmed cancellation selection.");
    ids.add(item.id);
  }
  for (const item of confirmed) {
    if (!shouldContinue()) break;
    let readForThisTarget=false;
    if (!refreshed || progress.processed%20===0 || Date.now()-checkedAt>=5000 || Date.now()<checkedAt) {
      await refresh();
      readForThisTarget=true;
    }
    if (!shouldContinue()) break;
    if (sameCancelablePrompt(item,live.get(item.id))) {
      if (!readForThisTarget) await refresh();
      if (!shouldContinue()) break;
      if (sameCancelablePrompt(item,live.get(item.id))) {
        const targetID=item.id;
        const response=await cancel(item);
        if (response===CANCEL_NOT_STARTED) break;
        assertNativeMutationResponse(response);
        progress.acknowledged++;
        live.delete(targetID);
      } else progress.skipped++;
    } else progress.skipped++;
    progress.processed++;
    onProgress({...progress});
  }
  return {...progress,stopped:progress.processed<progress.total};
}

/** A first-admission receipt. OpenCode 2.4.4 reconciles an identical message ID
 * with an existing pending or delivered user message. Never reuse it for
 * a different draft or silently retry without explicit user action.
 */
function newQueueMessageID() {
  const time=(BigInt(Date.now())*0x1000n).toString(16).slice(-12).padStart(12,"0");
  // getRandomValues is also available on browser contexts where randomUUID
  // is unavailable (e.g. a remote, non-secure HTTP GUI).
  const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16));
  return "msg_"+time+Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}
function validQueueAdmission(receipt) {
  return !!receipt && typeof receipt==="object" && !Array.isArray(receipt) &&
    typeof receipt.sessionID==="string" && !!receipt.sessionID.trim() &&
    typeof receipt.text==="string" && !!receipt.text.trim() &&
    typeof receipt.id==="string" && /^msg_[0-9a-f]{44,48}$/.test(receipt.id);
}
function reserveQueueMessage(existing, sessionID, text) {
  if (typeof sessionID!=="string" || !sessionID.trim() || typeof text!=="string" || !text.trim()) {
    throw new Error("A valid session and nonblank draft are required before reserving a message.");
  }
  if (existing !== undefined && existing !== null) {
    if (!validQueueAdmission(existing) || existing.sessionID !== sessionID || existing.text !== text) {
      throw new Error("Unresolved queue admission does not match the first draft. Review native history before changing drafts.");
    }
    return {id:existing.id,sessionID,text};
  }
  return {id:newQueueMessageID(),sessionID,text};
}
function assertNativeMutationResponse(response) {
  if (response === false || response?.accepted === false || response?.error ||
      response?.data === false || response?.data?.accepted === false || response?.data?.error) {
    throw new Error("Native operation was rejected or not confirmed; inspect current state.");
  }
  return response;
}
// Queue Manager sends text-only drafts. A matching ID and text alone are
// insufficient if a host hook or a reused native item added attachments.
// Only the current SDK's optional empty arrays are equivalent to absence.
function matchesTextOnlyAdmission(payload, reservation) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.text !== reservation.text ||
      !userMetadataAllowed(payload.metadata) ||
      !payload.metadata || !Object.hasOwn(payload.metadata, "opencode_queue_manager_admission") ||
      payload.metadata.opencode_queue_manager_admission !== reservation.id) return false;
  return ["files", "agents", "skills"].every(key =>
    payload[key] === undefined || (Array.isArray(payload[key]) && payload[key].length === 0));
}

function matchesQueueAdmission(response, reservation) {
  assertNativeMutationResponse(response);
  const item=response?.data??response;
  return validQueueAdmission(reservation) && isCancelableUserPrompt(item) &&
    item.id===reservation.id && item.sessionID===reservation.sessionID &&
    matchesTextOnlyAdmission(item.payload, reservation);
}

/**
 * One submitted admission may already have moved into message history when
 * the reply arrives, or the transport may have lost the acknowledgement.
 * Resolve only the exact durable receipt through read-only lookups. Never
 * invoke submit twice, and never treat a missing lookup as a rejection.
 */
async function confirmQueueSubmission({ reservation, submit, lookup, stillCurrent }) {
  if (!validQueueAdmission(reservation) || !stillCurrent()) {
    throw new Error("Queue admission is no longer current; no submission was started.");
  }
  const saved={id:reservation.id,sessionID:reservation.sessionID,text:reservation.text};
  let failure;
  try {
    const response=await submit();
    if(response===CANCEL_NOT_STARTED)return "not-started";
    if(matchesQueueAdmission(response,saved)) {
      if(!stillCurrent())throw new Error("Queue admission scope changed.");
      return "confirmed";
    }
    failure=new Error("Native admission reply did not match the saved receipt.");
  } catch(error) { failure=error; }
  if(!stillCurrent())throw new Error("Admission outcome is uncertain; inspect the original session and saved receipt.",{cause:failure});
  let observed;
  try { observed=await lookup(saved); }
  catch(error) {
    throw new Error("Admission could not be verified; the saved receipt must be retained.",{cause:error});
  }
  if(!stillCurrent())throw new Error("Admission scope changed during verification; keep the saved receipt.");
  if(observed==="pending"||observed==="delivered")return "confirmed";
  throw new Error("Admission was not confirmed. Keep the receipt and review the native inbox/history before retrying.",{cause:failure});
}

/** Resolve an uncertain previous send without initiating new model work. The
 * 2.4.4 client exposes pending items and the delivered message by exact ID.
 * Absence can also mean cancellation/deletion: only the user may authorize
 * another admission in that case.
 */
async function findQueueAdmission(client, reservation, options = {}) {
  if (!validQueueAdmission(reservation)) {
    throw new Error("Invalid saved queue admission receipt; no native lookup was performed.");
  }
  // Keep one immutable lookup identity even if a caller updates its own
  // receipt while the asynchronous reads are pending.
  const saved={sessionID:reservation.sessionID,id:reservation.id,text:reservation.text};
  const requestOptions={...options};
  const signal=requestOptions.signal;
  const assertActive=()=>{
    if (signal?.aborted) throw new Error("Admission verification was cancelled.");
  };
  const read=async(request)=>{
    assertActive();
    const response=signal?await awaitQueueRequest(signal,request):await request();
    assertActive();
    return response;
  };
  const pendingMatch=async()=>{
    assertActive();
    const pending=await read(()=>client.session.inbox.list({sessionID:saved.sessionID},{...requestOptions}));
    assertActive();
    const items=assertNativeInbox(pending,saved.sessionID);
    const queued=items.find(item=>item?.id===saved.id);
    if (!queued) return false;
    if (!matchesQueueAdmission(queued,saved)) throw new Error("Reserved ID belongs to an unexpected inbox item.");
    return true;
  };
  const isExactMissing=failure=>failure?._tag==="MessageNotFoundError" &&
    failure.sessionID===saved.sessionID && failure.messageID===saved.id;
  const historyMatch=async()=>{
    assertActive();
    let response;
    try {
      response=await read(()=>client.session.message.get({sessionID:saved.sessionID,messageID:saved.id},{...requestOptions}));
    } catch(error) {
      assertActive();
      if (isExactMissing(error?.data??error)) return false;
      throw error;
    }
    assertActive();
    const failure=response?.error?.data??response?.error??response?.data?.error?.data??response?.data?.error;
    if (isExactMissing(failure)) return false;
    assertNativeMutationResponse(response);
    const message=response?.data??response;
    if (message?.id!==saved.id || (message.sessionID!==undefined && message.sessionID!==saved.sessionID) ||
        message.type!=="user" || !matchesTextOnlyAdmission(message, saved)) {
      throw new Error("Reserved ID belongs to an unexpected delivered message.");
    }
    return true;
  };
  if (await pendingMatch()) return "pending";
  if (await historyMatch()) return "delivered";
  // Delivery may move an item from the inbox into history between reads.
  // Recheck both surfaces, not just the inbox, before reporting missing.
  // Even this bounded observation is NOT proof of historical non-execution.
  if (await pendingMatch()) return "pending";
  return await historyMatch() ? "delivered" : "missing";
}
return { MAX_BATCH, MAX_FILE_LINES, MAX_IMPORT_BYTES, MAX_DRAFT_BYTES, snapshotDraftRows, sameDraftRows, draftPayloadFits, sameAdmissionReceipt, validQueueAdmission, normalizeCount, repeatMessage, parseMessageLines, editAt, deleteAt, moveAt, summarize, flushDrafts, awaitQueueRequest, assertNativeInbox, isCancelableUserPrompt, sameCancelablePrompt, snapshotCancelablePrompts, CANCEL_NOT_STARTED, cancelConfirmedPrompts, newQueueMessageID, reserveQueueMessage, assertNativeMutationResponse, matchesQueueAdmission, confirmQueueSubmission, findQueueAdmission };
})();

// src/draft-order.mjs
const __oqmOrder = (() => {
/**
 * Pure, stable draft ordering helpers. Selections are original draft indices,
 * not prompt texts: duplicate messages can be moved independently.
 * All operations return a new array and updated selection without mutating input.
 */
function normalizeSelection(indices, length) {
  return [...new Set(indices)]
    .filter((index) => Number.isSafeInteger(index) && index >= 0 && index < length)
    .sort((a, b) => a - b);
}

function unchanged(items, selected) {
  return { items: [...items], selected: normalizeSelection(selected, items.length), changed: false };
}

function shiftSelected(items, indices, direction) {
  if (direction !== "up" && direction !== "down") throw new RangeError("Unknown shift direction");
  const selected = normalizeSelection(indices, items.length);
  if (!selected.length) return unchanged(items, selected);
  const next = [...items];
  const flags = items.map((_, index) => selected.includes(index));
  let changed = false;
  if (direction === "up") {
    for (let index = 1; index < next.length; index++) {
      if (!flags[index] || flags[index - 1]) continue;
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      [flags[index - 1], flags[index]] = [flags[index], flags[index - 1]];
      changed = true;
    }
  } else {
    for (let index = next.length - 2; index >= 0; index--) {
      if (!flags[index] || flags[index + 1]) continue;
      [next[index + 1], next[index]] = [next[index], next[index + 1]];
      [flags[index + 1], flags[index]] = [flags[index], flags[index + 1]];
      changed = true;
    }
  }
  return { items: next, selected: flags.flatMap((flag, index) => flag ? [index] : []), changed };
}

function moveSelectedToEdge(items, indices, edge) {
  if (edge !== "start" && edge !== "end") throw new RangeError("Unknown edge");
  const selected = normalizeSelection(indices, items.length);
  if (!selected.length) return unchanged(items, selected);
  const chosen = new Set(selected);
  const moved = selected.map((index) => items[index]);
  const rest = items.filter((_, index) => !chosen.has(index));
  const next = edge === "start" ? [...moved, ...rest] : [...rest, ...moved];
  const begin = edge === "start" ? 0 : rest.length;
  const newSelected = moved.map((_, index) => begin + index);
  return {
    items: next,
    selected: newSelected,
    changed: selected.some((oldIndex, index) => oldIndex !== newSelected[index]),
  };
}

/**
 * Move the dragged selection before or after the original target row.
 * When the target is part of the selected block it is a safe no-op.
 */
function dropSelected(items, indices, target, placement = "before") {
  if (placement !== "before" && placement !== "after") throw new RangeError("Unknown drop placement");
  const selected = normalizeSelection(indices, items.length);
  if (!selected.length || !Number.isInteger(target) || target < 0 || target >= items.length || selected.includes(target)) {
    return unchanged(items, selected);
  }
  const chosen = new Set(selected);
  const restIndices = items.map((_, index) => index).filter((index) => !chosen.has(index));
  const insertAt = restIndices.indexOf(target) + (placement === "after" ? 1 : 0);
  const moved = selected.map((index) => items[index]);
  const rest = restIndices.map((index) => items[index]);
  const next = [...rest.slice(0, insertAt), ...moved, ...rest.slice(insertAt)];
  const newSelected = moved.map((_, index) => insertAt + index);
  return {
    items: next,
    selected: newSelected,
    changed: selected.some((oldIndex, index) => oldIndex !== newSelected[index]),
  };
}
return { normalizeSelection, shiftSelected, moveSelectedToEdge, dropSelected };
})();

// src/i18n/labels.mjs
const __oqmLabels = (() => {
/** Full primary Desktop controls in 20 languages. Do not change key order. */
const UI_KEYS = ["open","subtitle","drafts","native","language","auto","repeat","count","prompt","addDraft","import","exampleLines","addLines","file","search","reverse","selectMatches","selectPage","selectAll","clearSelection","deleteSelected","moveUp","moveDown","moveStart","moveEnd","dragHelp","loadingDraft","emptyDraft","previous","next","clearAll","sendAll"];
const rows = {
  "en": [
    "Open Queue Manager",
    "Desktop · Session drafts · Native queue",
    "Draft list",
    "Native queue",
    "Language",
    "Follow OpenCode",
    "Repeat a prompt N times",
    "Count",
    "Prompt",
    "Add to drafts",
    "Paste lines or import TXT (one line = one message)",
    "continue; run tests; fix errors",
    "Add lines",
    "Choose TXT file",
    "Search messages",
    "Reverse",
    "Select matches",
    "Select page",
    "Select all",
    "Clear selection",
    "Delete selected",
    "↑ Move selected up",
    "↓ Move selected down",
    "⇡ To start",
    "⇣ To end",
    "☑ Select rows; drag ⠿ to reorder one or many. Alt+↑/↓/Home/End. Drafts only.",
    "Loading drafts…",
    "No messages found.",
    "Previous",
    "Next",
    "Clear all drafts",
    "Send all to queue"
  ],
  "tr": [
    "Queue Manager panelini aç",
    "Desktop · Oturuma özel taslaklar · Yerel kuyruk",
    "Taslak liste",
    "Gerçek kuyruk",
    "Dil",
    "OpenCode dilini kullan",
    "Aynı mesajı N kez oluştur",
    "Adet",
    "Mesaj",
    "Taslağa ekle",
    "Alt alta mesaj yapıştır veya TXT dosyası seç (1 satır = 1 mesaj)",
    "devam et; testleri çalıştır; hataları düzelt",
    "Satırları ekle",
    "TXT dosyası seç",
    "Mesajlarda ara",
    "Ters",
    "Eşleşenleri seç",
    "Bu sayfayı seç",
    "Tümünü seç",
    "Seçimi kaldır",
    "Seçilileri sil",
    "↑ Seçilileri yukarı",
    "↓ Seçilileri aşağı",
    "⇡ Başa",
    "⇣ Sona",
    "☑ Satırları işaretle; ⠿ tutamacından sürükle-bırak ile tekli veya toplu taşı. Klavye: Alt+↑/↓, Alt+Home/End. Yalnızca taslaklar.",
    "Taslaklar yükleniyor…",
    "Mesaj bulunamadı.",
    "Önceki",
    "Sonraki",
    "Bütün taslakları temizle",
    "Tümünü kuyruğa aktar"
  ],
  "de": [
    "Queue Manager öffnen",
    "Desktop · Sitzungsentwürfe · Warteschlange",
    "Entwürfe",
    "Echte Warteschlange",
    "Sprache",
    "OpenCode-Sprache",
    "Eine Nachricht N-mal wiederholen",
    "Anzahl",
    "Nachricht",
    "Zu Entwürfen hinzufügen",
    "Zeilen einfügen oder TXT importieren (eine Zeile = eine Nachricht)",
    "weiter; Tests ausführen; Fehler beheben",
    "Zeilen hinzufügen",
    "TXT-Datei wählen",
    "Nachrichten suchen",
    "Umkehren",
    "Treffer auswählen",
    "Seite auswählen",
    "Alle auswählen",
    "Auswahl aufheben",
    "Auswahl löschen",
    "↑ Auswahl nach oben",
    "↓ Auswahl nach unten",
    "⇡ An den Anfang",
    "⇣ Ans Ende",
    "☑ Zeilen markieren und mit ⠿ einzeln oder gemeinsam ziehen. Alt+↑/↓/Pos1/Ende. Nur Entwürfe.",
    "Entwürfe werden geladen…",
    "Keine Nachrichten gefunden.",
    "Zurück",
    "Weiter",
    "Alle Entwürfe löschen",
    "Alle einreihen"
  ],
  "fr": [
    "Ouvrir Queue Manager",
    "Desktop · Brouillons de session · File native",
    "Brouillons",
    "File réelle",
    "Langue",
    "Langue d’OpenCode",
    "Répéter un message N fois",
    "Nombre",
    "Message",
    "Ajouter aux brouillons",
    "Coller des lignes ou importer un TXT (1 ligne = 1 message)",
    "continuer; lancer les tests; corriger les erreurs",
    "Ajouter les lignes",
    "Choisir un TXT",
    "Rechercher des messages",
    "Inverser",
    "Sélectionner les résultats",
    "Sélectionner la page",
    "Tout sélectionner",
    "Désélectionner",
    "Supprimer la sélection",
    "↑ Monter la sélection",
    "↓ Descendre la sélection",
    "⇡ Au début",
    "⇣ À la fin",
    "☑ Cochez les lignes puis glissez ⠿ pour les déplacer ensemble. Alt+↑/↓/Début/Fin. Brouillons uniquement.",
    "Chargement des brouillons…",
    "Aucun message trouvé.",
    "Précédent",
    "Suivant",
    "Effacer les brouillons",
    "Tout envoyer à la file"
  ],
  "es": [
    "Abrir Queue Manager",
    "Escritorio · Borradores por sesión · Cola nativa",
    "Borradores",
    "Cola real",
    "Idioma",
    "Idioma de OpenCode",
    "Repetir un mensaje N veces",
    "Cantidad",
    "Mensaje",
    "Añadir a borradores",
    "Pega líneas o importa TXT (1 línea = 1 mensaje)",
    "continúa; ejecuta pruebas; corrige errores",
    "Añadir líneas",
    "Elegir TXT",
    "Buscar mensajes",
    "Invertir",
    "Seleccionar coincidencias",
    "Seleccionar página",
    "Seleccionar todo",
    "Quitar selección",
    "Eliminar selección",
    "↑ Subir selección",
    "↓ Bajar selección",
    "⇡ Al principio",
    "⇣ Al final",
    "☑ Marca filas y arrastra ⠿ para mover una o varias. Alt+↑/↓/Inicio/Fin. Solo borradores.",
    "Cargando borradores…",
    "No se encontraron mensajes.",
    "Anterior",
    "Siguiente",
    "Borrar borradores",
    "Enviar todo a la cola"
  ],
  "it": [
    "Apri Queue Manager",
    "Desktop · Bozze per sessione · Coda nativa",
    "Bozze",
    "Coda reale",
    "Lingua",
    "Lingua di OpenCode",
    "Ripeti un messaggio N volte",
    "Quantità",
    "Messaggio",
    "Aggiungi alle bozze",
    "Incolla righe o importa TXT (1 riga = 1 messaggio)",
    "continua; esegui i test; correggi errori",
    "Aggiungi righe",
    "Scegli TXT",
    "Cerca messaggi",
    "Inverti",
    "Seleziona risultati",
    "Seleziona pagina",
    "Seleziona tutto",
    "Deseleziona",
    "Elimina selezionati",
    "↑ Sposta su",
    "↓ Sposta giù",
    "⇡ All’inizio",
    "⇣ Alla fine",
    "☑ Seleziona righe e trascina ⠿ per spostarle insieme. Alt+↑/↓/Home/Fine. Solo bozze.",
    "Caricamento bozze…",
    "Nessun messaggio trovato.",
    "Precedente",
    "Successivo",
    "Cancella tutte le bozze",
    "Invia tutto in coda"
  ],
  "pt-BR": [
    "Abrir Queue Manager",
    "Desktop · Rascunhos por sessão · Fila nativa",
    "Rascunhos",
    "Fila real",
    "Idioma",
    "Idioma do OpenCode",
    "Repetir uma mensagem N vezes",
    "Quantidade",
    "Mensagem",
    "Adicionar aos rascunhos",
    "Cole linhas ou importe TXT (1 linha = 1 mensagem)",
    "continue; execute testes; corrija erros",
    "Adicionar linhas",
    "Escolher TXT",
    "Pesquisar mensagens",
    "Inverter",
    "Selecionar resultados",
    "Selecionar página",
    "Selecionar tudo",
    "Limpar seleção",
    "Excluir selecionados",
    "↑ Mover para cima",
    "↓ Mover para baixo",
    "⇡ Para o início",
    "⇣ Para o fim",
    "☑ Marque as linhas e arraste ⠿ para movê-las juntas. Alt+↑/↓/Home/End. Só rascunhos.",
    "Carregando rascunhos…",
    "Nenhuma mensagem encontrada.",
    "Anterior",
    "Próximo",
    "Limpar todos os rascunhos",
    "Enviar tudo para a fila"
  ],
  "ru": [
    "Открыть Queue Manager",
    "Десктоп · Черновики сеанса · Очередь OpenCode",
    "Черновики",
    "Реальная очередь",
    "Язык",
    "Язык OpenCode",
    "Повторить сообщение N раз",
    "Количество",
    "Сообщение",
    "Добавить в черновики",
    "Вставьте строки или импортируйте TXT (1 строка = 1 сообщение)",
    "продолжай; запусти тесты; исправь ошибки",
    "Добавить строки",
    "Выбрать TXT",
    "Поиск сообщений",
    "Обратить порядок",
    "Выбрать совпадения",
    "Выбрать страницу",
    "Выбрать всё",
    "Снять выделение",
    "Удалить выбранное",
    "↑ Поднять выбранное",
    "↓ Опустить выбранное",
    "⇡ В начало",
    "⇣ В конец",
    "☑ Отметьте строки и перетащите ⠿ для группового переноса. Alt+↑/↓/Home/End. Только черновики.",
    "Загрузка черновиков…",
    "Сообщения не найдены.",
    "Назад",
    "Далее",
    "Очистить черновики",
    "Отправить всё в очередь"
  ],
  "uk": [
    "Відкрити Queue Manager",
    "Desktop · Чернетки сеансу · Черга OpenCode",
    "Чернетки",
    "Реальна черга",
    "Мова",
    "Мова OpenCode",
    "Повторити повідомлення N разів",
    "Кількість",
    "Повідомлення",
    "Додати до чернеток",
    "Вставте рядки або імпортуйте TXT (1 рядок = 1 повідомлення)",
    "продовжуй; запусти тести; виправ помилки",
    "Додати рядки",
    "Вибрати TXT",
    "Шукати повідомлення",
    "Обернути порядок",
    "Вибрати збіги",
    "Вибрати сторінку",
    "Вибрати все",
    "Зняти виділення",
    "Видалити вибране",
    "↑ Перемістити вище",
    "↓ Перемістити нижче",
    "⇡ На початок",
    "⇣ У кінець",
    "☑ Позначте рядки й перетягніть ⠿ разом. Alt+↑/↓/Home/End. Лише чернетки.",
    "Завантаження чернеток…",
    "Повідомлень не знайдено.",
    "Назад",
    "Далі",
    "Очистити чернетки",
    "Надіслати все в чергу"
  ],
  "pl": [
    "Otwórz Queue Manager",
    "Desktop · Szkice sesji · Kolejka natywna",
    "Szkice",
    "Prawdziwa kolejka",
    "Język",
    "Język OpenCode",
    "Powtórz wiadomość N razy",
    "Liczba",
    "Wiadomość",
    "Dodaj do szkiców",
    "Wklej wiersze lub importuj TXT (1 wiersz = 1 wiadomość)",
    "kontynuuj; uruchom testy; napraw błędy",
    "Dodaj wiersze",
    "Wybierz TXT",
    "Szukaj wiadomości",
    "Odwróć",
    "Wybierz pasujące",
    "Wybierz stronę",
    "Zaznacz wszystko",
    "Wyczyść zaznaczenie",
    "Usuń zaznaczone",
    "↑ Przesuń w górę",
    "↓ Przesuń w dół",
    "⇡ Na początek",
    "⇣ Na koniec",
    "☑ Zaznacz wiersze i przeciągnij ⠿, aby przenieść grupę. Alt+↑/↓/Home/End. Tylko szkice.",
    "Ładowanie szkiców…",
    "Brak wiadomości.",
    "Poprzednia",
    "Następna",
    "Wyczyść wszystkie szkice",
    "Wyślij wszystko do kolejki"
  ],
  "nl": [
    "Queue Manager openen",
    "Desktop · Concepten per sessie · Wachtrij",
    "Concepten",
    "Echte wachtrij",
    "Taal",
    "OpenCode-taal",
    "Herhaal een bericht N keer",
    "Aantal",
    "Bericht",
    "Toevoegen aan concepten",
    "Plak regels of importeer TXT (1 regel = 1 bericht)",
    "ga door; voer tests uit; herstel fouten",
    "Regels toevoegen",
    "TXT kiezen",
    "Berichten zoeken",
    "Omkeren",
    "Overeenkomsten selecteren",
    "Pagina selecteren",
    "Alles selecteren",
    "Selectie wissen",
    "Selectie verwijderen",
    "↑ Selectie omhoog",
    "↓ Selectie omlaag",
    "⇡ Naar begin",
    "⇣ Naar einde",
    "☑ Vink regels aan en sleep ⠿ om ze samen te verplaatsen. Alt+↑/↓/Home/End. Alleen concepten.",
    "Concepten laden…",
    "Geen berichten gevonden.",
    "Vorige",
    "Volgende",
    "Alle concepten wissen",
    "Alles naar wachtrij"
  ],
  "sv": [
    "Öppna Queue Manager",
    "Desktop · Sessionsutkast · Inbyggd kö",
    "Utkast",
    "Verklig kö",
    "Språk",
    "OpenCodes språk",
    "Upprepa ett meddelande N gånger",
    "Antal",
    "Meddelande",
    "Lägg till utkast",
    "Klistra in rader eller importera TXT (1 rad = 1 meddelande)",
    "fortsätt; kör tester; rätta fel",
    "Lägg till rader",
    "Välj TXT",
    "Sök meddelanden",
    "Vänd ordning",
    "Markera träffar",
    "Markera sida",
    "Markera alla",
    "Avmarkera",
    "Ta bort markerade",
    "↑ Flytta upp",
    "↓ Flytta ned",
    "⇡ Till början",
    "⇣ Till slutet",
    "☑ Markera rader och dra ⠿ för att flytta flera samtidigt. Alt+↑/↓/Home/End. Bara utkast.",
    "Läser in utkast…",
    "Inga meddelanden hittades.",
    "Föregående",
    "Nästa",
    "Rensa alla utkast",
    "Skicka alla till kön"
  ],
  "ja": [
    "Queue Managerを開く",
    "デスクトップ · セッション別下書き · ネイティブキュー",
    "下書き一覧",
    "実際のキュー",
    "言語",
    "OpenCodeの言語",
    "メッセージをN回繰り返す",
    "件数",
    "メッセージ",
    "下書きに追加",
    "行を貼り付けるかTXTを読み込む（1行＝1メッセージ）",
    "続けて; テストを実行; エラーを修正",
    "行を追加",
    "TXTを選択",
    "メッセージを検索",
    "逆順",
    "一致を選択",
    "ページを選択",
    "すべて選択",
    "選択解除",
    "選択を削除",
    "↑ 選択を上へ",
    "↓ 選択を下へ",
    "⇡ 先頭へ",
    "⇣ 末尾へ",
    "☑ 行を選び⠿をドラッグすると複数行をまとめて移動できます。Alt+↑/↓/Home/End。下書きのみ。",
    "下書きを読み込み中…",
    "メッセージがありません。",
    "前へ",
    "次へ",
    "下書きをすべて削除",
    "すべてキューへ送信"
  ],
  "ko": [
    "Queue Manager 열기",
    "데스크톱 · 세션별 초안 · 기본 대기열",
    "초안 목록",
    "실제 대기열",
    "언어",
    "OpenCode 언어",
    "메시지를 N번 반복",
    "개수",
    "메시지",
    "초안에 추가",
    "줄을 붙여넣거나 TXT 가져오기 (한 줄 = 한 메시지)",
    "계속해; 테스트 실행; 오류 수정",
    "줄 추가",
    "TXT 선택",
    "메시지 검색",
    "역순",
    "일치 항목 선택",
    "페이지 선택",
    "전체 선택",
    "선택 해제",
    "선택 항목 삭제",
    "↑ 선택 항목 위로",
    "↓ 선택 항목 아래로",
    "⇡ 맨 앞으로",
    "⇣ 맨 뒤로",
    "☑ 항목을 체크하고 ⠿를 끌어 여러 개를 함께 이동합니다. Alt+↑/↓/Home/End. 초안만 해당합니다.",
    "초안 불러오는 중…",
    "메시지가 없습니다.",
    "이전",
    "다음",
    "모든 초안 지우기",
    "모두 대기열로 보내기"
  ],
  "zh-CN": [
    "打开 Queue Manager",
    "桌面版 · 会话草稿 · 原生队列",
    "草稿列表",
    "实际队列",
    "语言",
    "跟随 OpenCode",
    "将消息重复 N 次",
    "数量",
    "消息",
    "添加到草稿",
    "粘贴多行或导入 TXT（每行一条消息）",
    "继续; 运行测试; 修复错误",
    "添加多行",
    "选择 TXT",
    "搜索消息",
    "反转顺序",
    "选择匹配项",
    "选择本页",
    "全选",
    "取消选择",
    "删除选中项",
    "↑ 上移选中项",
    "↓ 下移选中项",
    "⇡ 移至开头",
    "⇣ 移至末尾",
    "☑ 勾选多行，再拖动 ⠿ 一起排序。快捷键 Alt+↑/↓/Home/End。仅影响草稿。",
    "正在加载草稿…",
    "没有找到消息。",
    "上一页",
    "下一页",
    "清空所有草稿",
    "全部加入队列"
  ],
  "ar": [
    "فتح Queue Manager",
    "سطح المكتب · مسودات الجلسة · قائمة الانتظار",
    "المسودات",
    "قائمة الانتظار الفعلية",
    "اللغة",
    "لغة OpenCode",
    "تكرار الرسالة N مرة",
    "العدد",
    "الرسالة",
    "إضافة إلى المسودات",
    "الصق أسطرًا أو استورد TXT (سطر واحد = رسالة واحدة)",
    "تابع; شغّل الاختبارات; أصلح الأخطاء",
    "إضافة الأسطر",
    "اختيار TXT",
    "البحث في الرسائل",
    "عكس الترتيب",
    "تحديد المطابقات",
    "تحديد الصفحة",
    "تحديد الكل",
    "إلغاء التحديد",
    "حذف المحدد",
    "↑ رفع المحدد",
    "↓ خفض المحدد",
    "⇡ إلى البداية",
    "⇣ إلى النهاية",
    "☑ حدد الأسطر واسحب ⠿ لنقل عدة رسائل معًا. Alt+↑/↓/Home/End. للمسودات فقط.",
    "جارٍ تحميل المسودات…",
    "لم يتم العثور على رسائل.",
    "السابق",
    "التالي",
    "مسح كل المسودات",
    "إرسال الكل إلى قائمة الانتظار"
  ],
  "hi": [
    "Queue Manager खोलें",
    "डेस्कटॉप · सत्र ड्राफ्ट · मूल कतार",
    "ड्राफ्ट सूची",
    "वास्तविक कतार",
    "भाषा",
    "OpenCode की भाषा",
    "संदेश N बार दोहराएँ",
    "संख्या",
    "संदेश",
    "ड्राफ्ट में जोड़ें",
    "पंक्तियाँ चिपकाएँ या TXT आयात करें (एक पंक्ति = एक संदेश)",
    "जारी रखो; परीक्षण चलाओ; त्रुटियाँ सुधारो",
    "पंक्तियाँ जोड़ें",
    "TXT चुनें",
    "संदेश खोजें",
    "क्रम उलटें",
    "मेल चुनें",
    "पृष्ठ चुनें",
    "सभी चुनें",
    "चयन हटाएँ",
    "चयनित हटाएँ",
    "↑ चयन ऊपर",
    "↓ चयन नीचे",
    "⇡ शुरू में",
    "⇣ अंत में",
    "☑ पंक्तियाँ चुनें और ⠿ खींचकर समूह में क्रम बदलें। Alt+↑/↓/Home/End। केवल ड्राफ्ट।",
    "ड्राफ्ट लोड हो रहे हैं…",
    "कोई संदेश नहीं मिला।",
    "पिछला",
    "अगला",
    "सभी ड्राफ्ट साफ़ करें",
    "सभी को कतार में भेजें"
  ],
  "id": [
    "Buka Queue Manager",
    "Desktop · Draf per sesi · Antrean bawaan",
    "Daftar draf",
    "Antrean nyata",
    "Bahasa",
    "Ikuti bahasa OpenCode",
    "Ulangi pesan N kali",
    "Jumlah",
    "Pesan",
    "Tambah ke draf",
    "Tempel baris atau impor TXT (1 baris = 1 pesan)",
    "lanjutkan; jalankan tes; perbaiki kesalahan",
    "Tambah baris",
    "Pilih TXT",
    "Cari pesan",
    "Balik urutan",
    "Pilih yang cocok",
    "Pilih halaman",
    "Pilih semua",
    "Hapus pilihan",
    "Hapus yang dipilih",
    "↑ Naikkan pilihan",
    "↓ Turunkan pilihan",
    "⇡ Ke awal",
    "⇣ Ke akhir",
    "☑ Centang baris dan seret ⠿ untuk memindahkan bersama. Alt+↑/↓/Home/End. Hanya draf.",
    "Memuat draf…",
    "Pesan tidak ditemukan.",
    "Sebelumnya",
    "Berikutnya",
    "Hapus semua draf",
    "Kirim semua ke antrean"
  ],
  "vi": [
    "Mở Queue Manager",
    "Máy tính · Bản nháp theo phiên · Hàng đợi gốc",
    "Danh sách nháp",
    "Hàng đợi thực",
    "Ngôn ngữ",
    "Theo ngôn ngữ OpenCode",
    "Lặp tin nhắn N lần",
    "Số lượng",
    "Tin nhắn",
    "Thêm vào bản nháp",
    "Dán các dòng hoặc nhập TXT (mỗi dòng = một tin nhắn)",
    "tiếp tục; chạy kiểm thử; sửa lỗi",
    "Thêm dòng",
    "Chọn TXT",
    "Tìm tin nhắn",
    "Đảo thứ tự",
    "Chọn kết quả khớp",
    "Chọn trang",
    "Chọn tất cả",
    "Bỏ chọn",
    "Xóa mục đã chọn",
    "↑ Chuyển lên",
    "↓ Chuyển xuống",
    "⇡ Lên đầu",
    "⇣ Xuống cuối",
    "☑ Chọn các dòng rồi kéo ⠿ để chuyển cùng lúc. Alt+↑/↓/Home/End. Chỉ bản nháp.",
    "Đang tải bản nháp…",
    "Không tìm thấy tin nhắn.",
    "Trước",
    "Tiếp",
    "Xóa mọi bản nháp",
    "Gửi tất cả vào hàng đợi"
  ],
  "fa": [
    "باز کردن Queue Manager",
    "دسکتاپ · پیش‌نویس‌های نشست · صف اصلی",
    "فهرست پیش‌نویس‌ها",
    "صف واقعی",
    "زبان",
    "زبان OpenCode",
    "تکرار پیام N بار",
    "تعداد",
    "پیام",
    "افزودن به پیش‌نویس",
    "سطرها را جای‌گذاری یا فایل TXT وارد کنید (هر سطر = یک پیام)",
    "ادامه بده; آزمون‌ها را اجرا کن; خطاها را رفع کن",
    "افزودن سطرها",
    "انتخاب TXT",
    "جست‌وجوی پیام‌ها",
    "معکوس کردن",
    "انتخاب موارد مطابق",
    "انتخاب صفحه",
    "انتخاب همه",
    "لغو انتخاب",
    "حذف انتخاب‌شده‌ها",
    "↑ انتقال به بالا",
    "↓ انتقال به پایین",
    "⇡ به ابتدا",
    "⇣ به انتها",
    "☑ سطرها را علامت بزنید و با کشیدن ⠿ گروهی جابه‌جا کنید. Alt+↑/↓/Home/End. فقط پیش‌نویس‌ها.",
    "بارگذاری پیش‌نویس‌ها…",
    "پیامی پیدا نشد.",
    "قبلی",
    "بعدی",
    "پاک‌کردن همه پیش‌نویس‌ها",
    "ارسال همه به صف"
  ]
};
const UI_LABELS = Object.fromEntries(
  Object.entries(rows).map(([lang, values]) => [lang,
    Object.fromEntries(UI_KEYS.map((key, index) => [key, values[index]]))
  ])
);
return { UI_KEYS, UI_LABELS };
})();

// src/i18n/details.mjs
const __oqmDetails = (() => {
/** Secondary controls, safety messages and feature descriptions in 20 locales. */
const DETAIL_KEYS = ["nativeHelp","refresh","cancelSelected","cancelAll","loadingNative","emptyNative","edit","save","duplicate","drag","singleUp","singleDown","singleTop","singleEnd","noSession","stageSafety","sendSafety","clearSafety","cancelSafety","deleteSafety","featureTitle","featureBody","pageWord","selectedWord","matchedWord","samplePrompt","draftWord","pendingWord"];
const rows = {
  "en": [
    "OpenCode's pending queue (running work is separate). Sort drafts before sending.",
    "Refresh",
    "Cancel selected pending",
    "Cancel all pending",
    "Loading queue…",
    "No pending messages.",
    "Edit",
    "Save",
    "Duplicate",
    "Drag",
    "Move up",
    "Move down",
    "Move to start",
    "Move to end",
    "Open a chat session first.",
    "Drafts only. Nothing is sent to the model yet.",
    "Sending can start model work and incur charges. Check the messages first.",
    "Only drafts will be cleared; the real queue stays unchanged.",
    "Only pending messages will be canceled; running work continues.",
    "Only the selected drafts will be deleted.",
    "Queue Manager features",
    "Create 10–500 repeated prompts, paste tasks or import TXT, edit and search drafts, reorder one or many messages by drag-and-drop, then explicitly send to the native OpenCode queue. Inspect or cancel pending messages; running tasks stay untouched.",
    "page",
    "selected",
    "matches",
    "continue",
    "drafts",
    "pending"
  ],
  "tr": [
    "OpenCode'un gerçek bekleyen kuyruğu (çalışan görev ayrı). Göndermeden önce taslakları sırala.",
    "Yenile",
    "Seçili mesajları iptal et",
    "Tüm bekleyenleri iptal et",
    "Kuyruk yükleniyor…",
    "Bekleyen mesaj yok.",
    "Düzenle",
    "Kaydet",
    "Kopyala",
    "Sürükle",
    "Yukarı taşı",
    "Aşağı taşı",
    "En başa taşı",
    "En sona taşı",
    "Önce bir OpenCode sohbet oturumu aç.",
    "Yalnızca taslak. Henüz modele mesaj gönderilmeyecek.",
    "Gönderim model çalışmasını başlatabilir ve maliyet oluşturabilir. Önce mesajları kontrol et.",
    "Yalnızca taslaklar silinir; gerçek kuyruk değişmez.",
    "Yalnızca bekleyen mesajlar iptal edilir; çalışan görev sürer.",
    "Yalnızca seçilen taslaklar silinir.",
    "Queue Manager özellikleri",
    "10–500 kez mesaj tekrarla, görevleri yapıştır veya TXT içe aktar, taslakları düzenle ve ara, bir veya birden çok mesajı sürükle-bırak ile sırala, ardından onaylayarak OpenCode kuyruğuna gönder. Bekleyenleri görüntüle/iptal et; çalışan görev etkilenmez.",
    "sayfa",
    "seçili",
    "eşleşen",
    "devam et",
    "taslak",
    "bekleyen"
  ],
  "de": [
    "Echte OpenCode-Warteschlange (laufende Aufgaben separat). Entwürfe vor dem Senden sortieren.",
    "Aktualisieren",
    "Ausgewählte wartende abbrechen",
    "Alle wartenden abbrechen",
    "Warteschlange lädt…",
    "Keine wartenden Nachrichten.",
    "Bearbeiten",
    "Speichern",
    "Duplizieren",
    "Ziehen",
    "Nach oben",
    "Nach unten",
    "An den Anfang",
    "Ans Ende",
    "Bitte zuerst einen Chat öffnen.",
    "Nur Entwürfe; noch nichts an das Modell gesendet.",
    "Das Senden kann Modellarbeit starten und Kosten verursachen. Bitte vorher prüfen.",
    "Nur Entwürfe werden gelöscht; die echte Warteschlange bleibt erhalten.",
    "Nur wartende Nachrichten werden abgebrochen; laufende Arbeit geht weiter.",
    "Nur ausgewählte Entwürfe werden gelöscht.",
    "Funktionen des Queue Managers",
    "Nachrichten 10–500 Mal wiederholen, Aufgaben einfügen oder TXT importieren, Entwürfe bearbeiten und durchsuchen, einzelne oder mehrere Einträge per Drag-and-drop sortieren und nach Bestätigung in die OpenCode-Warteschlange senden. Wartende Nachrichten anzeigen oder abbrechen; laufende Aufgaben bleiben unberührt.",
    "Seite",
    "ausgewählt",
    "Treffer",
    "weiter",
    "Entwürfe",
    "wartend"
  ],
  "fr": [
    "File d'attente OpenCode (tâches actives à part). Triez les brouillons avant l'envoi.",
    "Actualiser",
    "Annuler les éléments sélectionnés",
    "Annuler tous les éléments en attente",
    "Chargement de la file…",
    "Aucun élément en attente.",
    "Modifier",
    "Enregistrer",
    "Dupliquer",
    "Glisser",
    "Monter",
    "Descendre",
    "Placer au début",
    "Placer à la fin",
    "Ouvrez d'abord une conversation.",
    "Brouillons seulement : aucun message envoyé au modèle.",
    "L'envoi peut lancer des tâches du modèle et engendrer des frais. Vérifiez avant.",
    "Seuls les brouillons seront effacés, pas la file réelle.",
    "Seuls les messages en attente seront annulés, pas le travail en cours.",
    "Seuls les brouillons sélectionnés seront supprimés.",
    "Fonctions de Queue Manager",
    "Répétez un message 10 à 500 fois, collez des tâches ou importez un TXT, modifiez et recherchez les brouillons, réordonnez un ou plusieurs messages par glisser-déposer, puis confirmez leur envoi à la file native OpenCode. Consultez ou annulez les messages en attente sans toucher aux tâches actives.",
    "page",
    "sélectionnés",
    "résultats",
    "continuer",
    "brouillons",
    "en attente"
  ],
  "es": [
    "Cola real de OpenCode (las tareas en curso van aparte). Ordena los borradores antes de enviarlos.",
    "Actualizar",
    "Cancelar pendientes seleccionados",
    "Cancelar todos los pendientes",
    "Cargando cola…",
    "No hay mensajes pendientes.",
    "Editar",
    "Guardar",
    "Duplicar",
    "Arrastrar",
    "Subir",
    "Bajar",
    "Mover al inicio",
    "Mover al final",
    "Abre primero una sesión de chat.",
    "Solo borradores; todavía no se envía nada al modelo.",
    "El envío puede iniciar tareas del modelo y generar costes. Revisa antes.",
    "Solo se borran los borradores; la cola real no cambia.",
    "Solo se cancelan los mensajes pendientes; la tarea activa continúa.",
    "Solo se eliminarán los borradores elegidos.",
    "Funciones de Queue Manager",
    "Repite mensajes de 10 a 500 veces, pega tareas o importa TXT, edita y busca borradores, reordena uno o varios con arrastrar y soltar y envíalos a la cola nativa de OpenCode tras confirmar. Consulta o cancela pendientes sin afectar las tareas activas.",
    "página",
    "seleccionados",
    "coincidencias",
    "continúa",
    "borradores",
    "pendientes"
  ],
  "it": [
    "Coda reale di OpenCode (lavori in corso separati). Ordina le bozze prima dell'invio.",
    "Aggiorna",
    "Annulla selezionati in attesa",
    "Annulla tutti in attesa",
    "Caricamento coda…",
    "Nessun messaggio in attesa.",
    "Modifica",
    "Salva",
    "Duplica",
    "Trascina",
    "Sposta su",
    "Sposta giù",
    "All'inizio",
    "Alla fine",
    "Apri prima una sessione chat.",
    "Solo bozze: nessun messaggio è stato inviato al modello.",
    "L'invio può avviare il modello e generare costi. Controlla prima.",
    "Vengono eliminate solo le bozze, non la coda reale.",
    "Vengono annullati solo i messaggi in attesa; il lavoro attivo continua.",
    "Vengono eliminate solo le bozze selezionate.",
    "Funzionalità di Queue Manager",
    "Ripeti messaggi 10–500 volte, incolla attività o importa TXT, modifica e cerca bozze, riordina uno o più messaggi tramite trascinamento e invia alla coda nativa OpenCode dopo conferma. Visualizza o annulla i messaggi in attesa senza interrompere quelli attivi.",
    "pagina",
    "selezionati",
    "risultati",
    "continua",
    "bozze",
    "in attesa"
  ],
  "pt-BR": [
    "Fila pendente do OpenCode (trabalho ativo separado). Ordene os rascunhos antes de enviar.",
    "Atualizar",
    "Cancelar pendentes selecionados",
    "Cancelar todos os pendentes",
    "Carregando fila…",
    "Nenhuma mensagem pendente.",
    "Editar",
    "Salvar",
    "Duplicar",
    "Arrastar",
    "Mover para cima",
    "Mover para baixo",
    "Mover para o início",
    "Mover para o fim",
    "Abra uma conversa primeiro.",
    "Apenas rascunhos: nada foi enviado ao modelo.",
    "O envio pode iniciar trabalho do modelo e gerar custos. Revise antes.",
    "Somente rascunhos serão apagados; a fila real não muda.",
    "Somente mensagens pendentes serão canceladas; o trabalho ativo continua.",
    "Somente os rascunhos selecionados serão excluídos.",
    "Recursos do Queue Manager",
    "Repita mensagens 10–500 vezes, cole tarefas ou importe TXT, edite e pesquise rascunhos, reordene uma ou várias mensagens arrastando e solte na fila nativa do OpenCode após confirmar. Veja ou cancele pendentes sem afetar tarefas em execução.",
    "página",
    "selecionados",
    "resultados",
    "continue",
    "rascunhos",
    "pendentes"
  ],
  "ru": [
    "Ожидающая очередь OpenCode (текущие задачи отдельно). Сортируйте черновики до отправки.",
    "Обновить",
    "Отменить выбранные ожидающие",
    "Отменить все ожидающие",
    "Загрузка очереди…",
    "Нет ожидающих сообщений.",
    "Изменить",
    "Сохранить",
    "Дублировать",
    "Перетащить",
    "Переместить вверх",
    "Переместить вниз",
    "В начало",
    "В конец",
    "Сначала откройте чат.",
    "Только черновики; модель ещё ничего не получила.",
    "Отправка может запустить работу модели и привести к расходам. Проверьте заранее.",
    "Удаляются только черновики; настоящая очередь сохраняется.",
    "Отменяются только ожидающие сообщения; текущая работа продолжается.",
    "Удаляются только выбранные черновики.",
    "Возможности Queue Manager",
    "Повторяйте сообщения 10–500 раз, вставляйте задачи или импортируйте TXT, редактируйте и ищите черновики, перетаскивайте отдельные или несколько сообщений и после подтверждения отправляйте их в очередь OpenCode. Просматривайте или отменяйте ожидающие сообщения без остановки текущих задач.",
    "страница",
    "выбрано",
    "совпадений",
    "продолжай",
    "черновиков",
    "ожидает"
  ],
  "uk": [
    "Черга очікування OpenCode (активні завдання окремо). Упорядкуйте чернетки до надсилання.",
    "Оновити",
    "Скасувати вибрані очікування",
    "Скасувати всі очікування",
    "Завантаження черги…",
    "Немає повідомлень в очікуванні.",
    "Редагувати",
    "Зберегти",
    "Дублювати",
    "Перетягнути",
    "Перемістити вище",
    "Перемістити нижче",
    "На початок",
    "У кінець",
    "Спершу відкрийте чат.",
    "Лише чернетки; модель ще нічого не отримала.",
    "Надсилання може запустити роботу моделі й спричинити витрати. Перевірте спершу.",
    "Видаляються лише чернетки; реальна черга не змінюється.",
    "Скасовуються лише очікувані повідомлення; активна робота триває.",
    "Видаляються лише вибрані чернетки.",
    "Можливості Queue Manager",
    "Повторюйте повідомлення 10–500 разів, вставляйте завдання чи імпортуйте TXT, редагуйте й шукайте чернетки, перетягуйте одне або кілька повідомлень і після підтвердження надсилайте їх у чергу OpenCode. Переглядайте або скасовуйте очікування без зупинки активних завдань.",
    "сторінка",
    "вибрано",
    "збігів",
    "продовжуй",
    "чернеток",
    "очікують"
  ],
  "pl": [
    "Kolejka oczekujących OpenCode (trwające zadania osobno). Sortuj szkice przed wysłaniem.",
    "Odśwież",
    "Anuluj zaznaczone oczekujące",
    "Anuluj wszystkie oczekujące",
    "Ładowanie kolejki…",
    "Brak oczekujących wiadomości.",
    "Edytuj",
    "Zapisz",
    "Duplikuj",
    "Przeciągnij",
    "Przenieś w górę",
    "Przenieś w dół",
    "Na początek",
    "Na koniec",
    "Najpierw otwórz rozmowę.",
    "Tylko szkice; nic nie wysłano jeszcze do modelu.",
    "Wysłanie może uruchomić model i generować koszty. Sprawdź najpierw.",
    "Usuwane są tylko szkice, prawdziwa kolejka bez zmian.",
    "Anulowane są tylko oczekujące wiadomości; trwające zadania nadal działają.",
    "Usuwane są tylko wybrane szkice.",
    "Funkcje Queue Manager",
    "Powtarzaj wiadomości 10–500 razy, wklejaj zadania lub importuj TXT, edytuj i wyszukuj szkice, przeciągaj pojedyncze lub grupy wiadomości, a następnie po zatwierdzeniu wysyłaj do kolejki OpenCode. Przeglądaj i anuluj oczekujące wiadomości bez zatrzymywania aktywnych zadań.",
    "strona",
    "wybrano",
    "dopasowań",
    "kontynuuj",
    "szkiców",
    "oczekuje"
  ],
  "nl": [
    "Echte wachtrij van OpenCode (lopende taken apart). Sorteer concepten vóór verzending.",
    "Vernieuwen",
    "Geselecteerde wachtenden annuleren",
    "Alle wachtenden annuleren",
    "Wachtrij laden…",
    "Geen wachtende berichten.",
    "Bewerken",
    "Opslaan",
    "Dupliceren",
    "Slepen",
    "Omhoog verplaatsen",
    "Omlaag verplaatsen",
    "Naar begin",
    "Naar einde",
    "Open eerst een chatsessie.",
    "Alleen concepten; nog niets naar het model verzonden.",
    "Verzenden kan modelwerk starten en kosten veroorzaken. Controleer vooraf.",
    "Alleen concepten worden gewist; de echte wachtrij blijft intact.",
    "Alleen wachtende berichten worden geannuleerd; actief werk gaat door.",
    "Alleen geselecteerde concepten worden verwijderd.",
    "Functies van Queue Manager",
    "Herhaal berichten 10–500 keer, plak taken of importeer TXT, bewerk en doorzoek concepten, versleep één of meerdere berichten en stuur ze na bevestiging naar de native OpenCode-wachtrij. Bekijk of annuleer wachtende berichten zonder actieve taken te stoppen.",
    "pagina",
    "geselecteerd",
    "treffers",
    "ga door",
    "concepten",
    "wachtend"
  ],
  "sv": [
    "OpenCodes väntande kö (pågående arbete separat). Sortera utkast före sändning.",
    "Uppdatera",
    "Avbryt markerade väntande",
    "Avbryt alla väntande",
    "Läser in kön…",
    "Inga väntande meddelanden.",
    "Redigera",
    "Spara",
    "Duplicera",
    "Dra",
    "Flytta upp",
    "Flytta ned",
    "Till början",
    "Till slutet",
    "Öppna en chatt först.",
    "Endast utkast; inget skickas till modellen ännu.",
    "Att skicka kan starta modellarbete och innebära kostnader. Granska först.",
    "Bara utkast tas bort; den riktiga kön påverkas inte.",
    "Bara väntande meddelanden avbryts; pågående arbete fortsätter.",
    "Bara valda utkast tas bort.",
    "Queue Managers funktioner",
    "Upprepa meddelanden 10–500 gånger, klistra in uppgifter eller importera TXT, redigera och sök bland utkast, dra enstaka eller flera meddelanden till rätt ordning och skicka till OpenCodes kö efter bekräftelse. Se och avbryt väntande meddelanden utan att störa pågående uppgifter.",
    "sida",
    "markerade",
    "träffar",
    "fortsätt",
    "utkast",
    "väntar"
  ],
  "ja": [
    "OpenCodeの保留キュー（実行中の処理とは別）。送信前に下書きを並べ替えてください。",
    "更新",
    "選択した保留を取消",
    "保留をすべて取消",
    "キューを読み込み中…",
    "保留中のメッセージはありません。",
    "編集",
    "保存",
    "複製",
    "ドラッグ",
    "上へ移動",
    "下へ移動",
    "先頭へ",
    "末尾へ",
    "先にチャットを開いてください。",
    "下書きのみ。まだモデルには送信されません。",
    "送信するとモデルの処理が始まり料金が発生する場合があります。内容を確認してください。",
    "下書きのみ削除。実際のキューには影響しません。",
    "保留中のメッセージのみ取り消します。実行中の処理は続きます。",
    "選択した下書きのみ削除されます。",
    "Queue Managerの機能",
    "メッセージを10〜500回繰り返し、タスクの貼り付けやTXTの読み込み、下書きの編集・検索、単一または複数メッセージのドラッグで順序を変更し、確認後にOpenCodeのキューへ送信できます。実行中の処理を止めずに保留中のメッセージを確認・取り消せます。",
    "ページ",
    "選択中",
    "一致",
    "続けて",
    "下書き",
    "保留"
  ],
  "ko": [
    "OpenCode 대기 메시지 목록(실행 중 작업과 별도). 보내기 전에 초안 순서를 정하세요.",
    "새로고침",
    "선택한 대기 메시지 취소",
    "모든 대기 메시지 취소",
    "대기열 불러오는 중…",
    "대기 메시지가 없습니다.",
    "편집",
    "저장",
    "복제",
    "끌기",
    "위로 이동",
    "아래로 이동",
    "맨 앞으로",
    "맨 뒤로",
    "먼저 채팅 세션을 여세요.",
    "초안만 준비됩니다. 모델에는 아직 전송하지 않습니다.",
    "전송 시 모델 작업이 시작되어 비용이 발생할 수 있습니다. 먼저 확인하세요.",
    "초안만 지우며 실제 대기열은 그대로 둡니다.",
    "대기 메시지만 취소합니다. 실행 중인 작업은 계속됩니다.",
    "선택한 초안만 삭제됩니다.",
    "Queue Manager 기능",
    "메시지를 10~500회 반복하고 작업 목록을 붙여넣거나 TXT를 가져와 초안을 편집·검색하고, 하나 또는 여러 메시지를 끌어 순서를 바꾼 뒤 확인하고 OpenCode 대기열로 전송합니다. 진행 중인 작업은 유지한 채 대기 메시지를 확인하거나 취소할 수 있습니다.",
    "페이지",
    "선택",
    "일치",
    "계속해",
    "초안",
    "대기"
  ],
  "zh-CN": [
    "OpenCode 待处理队列（与运行中的任务分开）。请先整理草稿再发送。",
    "刷新",
    "取消选中的待处理消息",
    "取消所有待处理消息",
    "正在加载队列…",
    "没有待处理消息。",
    "编辑",
    "保存",
    "复制",
    "拖动",
    "上移",
    "下移",
    "移至开头",
    "移至末尾",
    "请先打开聊天会话。",
    "仅保存草稿，尚未发送给模型。",
    "发送后可能启动模型工作并产生费用，请先检查。",
    "仅清空草稿，不影响实际队列。",
    "仅取消待处理消息，不停止正在运行的任务。",
    "仅删除选中的草稿。",
    "Queue Manager 功能",
    "将消息重复 10–500 次，粘贴任务或导入 TXT，编辑和搜索草稿，通过拖放调整单条或多条消息的顺序，并在确认后发送到 OpenCode 原生队列。可以查看或取消待处理消息，不会中断运行中的任务。",
    "页",
    "已选",
    "匹配",
    "继续",
    "草稿",
    "待处理"
  ],
  "ar": [
    "قائمة انتظار OpenCode الفعلية (العمل الجاري منفصل). رتّب المسودات قبل الإرسال.",
    "تحديث",
    "إلغاء المحدد من المنتظر",
    "إلغاء كل المنتظر",
    "جارٍ تحميل القائمة…",
    "لا توجد رسائل منتظرة.",
    "تعديل",
    "حفظ",
    "تكرار نسخة",
    "سحب",
    "للأعلى",
    "للأسفل",
    "إلى البداية",
    "إلى النهاية",
    "افتح جلسة محادثة أولًا.",
    "مسودات فقط؛ لم يُرسل شيء إلى النموذج بعد.",
    "قد يبدأ الإرسال عمل النموذج وتترتب عليه رسوم. راجع الرسائل أولًا.",
    "ستُمسح المسودات فقط؛ تبقى قائمة الانتظار الفعلية كما هي.",
    "تُلغى الرسائل المنتظرة فقط؛ يستمر العمل الجاري.",
    "ستُحذف المسودات المحددة فقط.",
    "ميزات Queue Manager",
    "كرّر الرسائل من 10 إلى 500 مرة، والصق المهام أو استورد TXT، وعدّل المسودات وابحث فيها، وأعد ترتيب رسالة واحدة أو عدة رسائل بالسحب والإفلات، ثم أرسلها إلى قائمة OpenCode بعد التأكيد. اعرض الرسائل المنتظرة أو ألغها دون إيقاف العمل الجاري.",
    "صفحة",
    "محدد",
    "مطابق",
    "تابع",
    "مسودات",
    "منتظر"
  ],
  "hi": [
    "OpenCode की प्रतीक्षारत कतार (चल रहा काम अलग)। भेजने से पहले ड्राफ्ट क्रम बदलें।",
    "ताज़ा करें",
    "चयनित लंबित रद्द करें",
    "सभी लंबित रद्द करें",
    "कतार लोड हो रही है…",
    "कोई लंबित संदेश नहीं।",
    "संपादित करें",
    "सहेजें",
    "प्रतिलिपि",
    "खींचें",
    "ऊपर ले जाएँ",
    "नीचे ले जाएँ",
    "शुरू में",
    "अंत में",
    "पहले चैट सत्र खोलें।",
    "केवल ड्राफ्ट; मॉडल को अभी कुछ नहीं भेजा गया।",
    "भेजने से मॉडल का काम शुरू हो सकता है और लागत लग सकती है। पहले जाँचें।",
    "केवल ड्राफ्ट मिटेंगे; असली कतार नहीं बदलेगी।",
    "केवल लंबित संदेश रद्द होंगे; चालू काम जारी रहेगा।",
    "केवल चुने हुए ड्राफ्ट मिटेंगे।",
    "Queue Manager की सुविधाएँ",
    "संदेशों को 10–500 बार दोहराएँ, कार्य चिपकाएँ या TXT आयात करें, ड्राफ्ट संपादित और खोजें, एक या कई संदेश खींचकर क्रम बदलें, फिर पुष्टि करके OpenCode की मूल कतार में भेजें। चल रहे कार्य को रोके बिना लंबित संदेश देखें या रद्द करें।",
    "पृष्ठ",
    "चयनित",
    "मिलान",
    "जारी रखो",
    "ड्राफ्ट",
    "लंबित"
  ],
  "id": [
    "Antrean menunggu OpenCode (tugas aktif terpisah). Urutkan draf sebelum mengirim.",
    "Segarkan",
    "Batalkan pendings terpilih",
    "Batalkan semua yang menunggu",
    "Memuat antrean…",
    "Tidak ada pesan menunggu.",
    "Edit",
    "Simpan",
    "Duplikat",
    "Seret",
    "Pindah ke atas",
    "Pindah ke bawah",
    "Ke awal",
    "Ke akhir",
    "Buka sesi obrolan terlebih dahulu.",
    "Hanya draf; belum ada pesan yang dikirim ke model.",
    "Mengirim dapat memulai kerja model dan menimbulkan biaya. Periksa dahulu.",
    "Hanya draf yang dihapus; antrean asli tetap.",
    "Hanya pesan yang menunggu dibatalkan; pekerjaan aktif berlanjut.",
    "Hanya draf terpilih yang dihapus.",
    "Fitur Queue Manager",
    "Ulangi pesan 10–500 kali, tempel tugas atau impor TXT, edit dan cari draf, atur ulang satu atau banyak pesan dengan seret dan lepas, lalu kirim ke antrean bawaan OpenCode setelah konfirmasi. Lihat atau batalkan pesan menunggu tanpa mengganggu tugas aktif.",
    "halaman",
    "dipilih",
    "cocok",
    "lanjutkan",
    "draf",
    "menunggu"
  ],
  "vi": [
    "Hàng đợi đang chờ của OpenCode (tác vụ đang chạy tách riêng). Sắp xếp nháp trước khi gửi.",
    "Làm mới",
    "Hủy các mục chờ đã chọn",
    "Hủy mọi mục đang chờ",
    "Đang tải hàng đợi…",
    "Không có tin nhắn đang chờ.",
    "Sửa",
    "Lưu",
    "Nhân bản",
    "Kéo",
    "Di chuyển lên",
    "Di chuyển xuống",
    "Lên đầu",
    "Xuống cuối",
    "Hãy mở phiên trò chuyện trước.",
    "Chỉ là bản nháp; chưa gửi gì đến mô hình.",
    "Gửi có thể kích hoạt mô hình và phát sinh phí. Hãy kiểm tra trước.",
    "Chỉ xóa bản nháp, không thay đổi hàng đợi thực.",
    "Chỉ hủy tin nhắn đang chờ; tác vụ đang chạy vẫn tiếp tục.",
    "Chỉ xóa bản nháp đã chọn.",
    "Tính năng Queue Manager",
    "Lặp tin nhắn 10–500 lần, dán tác vụ hoặc nhập TXT, sửa và tìm kiếm bản nháp, kéo thả một hay nhiều tin nhắn để đổi thứ tự rồi xác nhận gửi vào hàng đợi OpenCode. Xem hoặc hủy tin nhắn đang chờ mà không dừng tác vụ đang chạy.",
    "trang",
    "đã chọn",
    "khớp",
    "tiếp tục",
    "bản nháp",
    "đang chờ"
  ],
  "fa": [
    "صف واقعی OpenCode (کارهای در حال اجرا جدا هستند). پیش‌نویس‌ها را قبل از ارسال مرتب کنید.",
    "تازه‌سازی",
    "لغو موارد انتخابی در انتظار",
    "لغو همهٔ موارد در انتظار",
    "بارگذاری صف…",
    "پیام در انتظاری وجود ندارد.",
    "ویرایش",
    "ذخیره",
    "تکثیر",
    "کشیدن",
    "انتقال به بالا",
    "انتقال به پایین",
    "به ابتدا",
    "به انتها",
    "ابتدا یک گفت‌وگو باز کنید.",
    "فقط پیش‌نویس؛ هنوز چیزی به مدل فرستاده نشده است.",
    "ارسال ممکن است اجرای مدل را آغاز کند و هزینه داشته باشد. ابتدا بررسی کنید.",
    "فقط پیش‌نویس‌ها پاک می‌شوند؛ صف واقعی تغییر نمی‌کند.",
    "فقط پیام‌های منتظر لغو می‌شوند؛ کار جاری ادامه می‌یابد.",
    "فقط پیش‌نویس‌های انتخاب‌شده حذف می‌شوند.",
    "امکانات Queue Manager",
    "پیام‌ها را ۱۰ تا ۵۰۰ بار تکرار کنید، کارها را جای‌گذاری یا TXT وارد کنید، پیش‌نویس‌ها را ویرایش و جست‌وجو کنید، یک یا چند پیام را با کشیدن مرتب کنید و پس از تأیید به صف OpenCode بفرستید. پیام‌های منتظر را بدون توقف کارهای جاری ببینید یا لغو کنید.",
    "صفحه",
    "انتخاب‌شده",
    "مطابق",
    "ادامه بده",
    "پیش‌نویس",
    "منتظر"
  ]
};
const DETAIL_LABELS = Object.fromEntries(
  Object.entries(rows).map(([lang, values]) => [lang,
    Object.fromEntries(DETAIL_KEYS.map((key, index) => [key, values[index]]))
  ])
);
return { DETAIL_KEYS, DETAIL_LABELS };
})();

// src/i18n/index.mjs
const __oqmI18n = (() => {
const { UI_LABELS, UI_KEYS } = __oqmLabels;
const { DETAIL_LABELS, DETAIL_KEYS } = __oqmDetails;

const LANGUAGE_OPTIONS = Object.freeze([
  { code: "auto", name: "🌐 Auto / Otomatik" },
  { code: "tr", name: "Türkçe" },
  { code: "en", name: "English" },
  { code: "de", name: "Deutsch" },
  { code: "fr", name: "Français" },
  { code: "es", name: "Español" },
  { code: "it", name: "Italiano" },
  { code: "pt-BR", name: "Português (Brasil)" },
  { code: "ru", name: "Русский" },
  { code: "uk", name: "Українська" },
  { code: "pl", name: "Polski" },
  { code: "nl", name: "Nederlands" },
  { code: "sv", name: "Svenska" },
  { code: "ja", name: "日本語" },
  { code: "ko", name: "한국어" },
  { code: "zh-CN", name: "简体中文" },
  { code: "ar", name: "العربية" },
  { code: "hi", name: "हिन्दी" },
  { code: "id", name: "Bahasa Indonesia" },
  { code: "vi", name: "Tiếng Việt" },
  { code: "fa", name: "فارسی" },
]);

const SUPPORTED_LANGUAGES = Object.freeze(LANGUAGE_OPTIONS.filter((entry) => entry.code !== "auto").map((entry) => entry.code));
const REQUIRED_KEYS = Object.freeze([...UI_KEYS, ...DETAIL_KEYS]);

const fallback = {
  en: {
    "title": "Queue Manager",
    "nativeUnavailable": "Native queue unavailable. Any displayed items are from the last successful read; refresh before cancelling.",
    "nativeUnknown": "Native queue not yet confirmed.",
    "cancelRequested": "{count} cancellation requests acknowledged. Items may already have been delivered; refresh to inspect the queue.",
    "cancelPartial": "{count} cancellation requests acknowledged before an uncertain result.",
    "cancelSummary": "{count} cancellation requests acknowledged; {skipped} changed or absent; {remaining} not processed. Refresh to inspect the native queue.",
    "cancelProgress": "{sent} / {total} inspected; {count} acknowledged; {skipped} skipped; {remaining} remaining.",
    "stopCancelling": "Stop after current request",
    "stoppingCancel": "Stopping after the current cancellation request…",
    "sendLimit": "Messages per send",
    "sendLimitAll": "All drafts",
    "sendBatch": "Send first {count}",
    "stopSending": "Stop after current message",
    "stoppingSend": "Stopping after the current message…",
    "sendingProgress": "{sent} / {total} processed",
    "publishCheckpoint": "{confirmed} native admissions confirmed; {processed} local drafts reconciled.",
    "sendingStopped": "Stopped sending after {sent} of {total}. Unsent drafts remain; admitted native messages are unchanged.",
    "nativeUpdated": "Last confirmed: {time}",
    "nativeProtected": "Host-managed / not cancelable",
    "nativeMatches": "{shown} / {total} pending · {selected} selected",
    "error.title": "Queue Manager error",
    "error.prefix": "Error",
    "error.countEmpty": "Repeat count cannot be blank.",
    "error.countRange": "Repeat count must be between 1 and {max}.",
    "error.linesEmpty": "Add at least one non-empty line.",
    "error.importSize": "Import exceeds the 4 MiB size limit.",
    "error.importEncoding": "Import must be a valid UTF-8 text file.",
    "error.linesMax": "Maximum {max} lines per import.",
    "error.draftsMax": "Maximum {max} drafts per session.",
    "error.draftBytes": "Draft text exceeds 16 MiB per session. Remove or send existing drafts first.",
    "error.messageEmpty": "Message cannot be blank.",
    "error.draftsLoading": "Drafts are still loading. Try again.",
    "error.draftsInvalid": "Draft storage is invalid. Saved data has been preserved. Inspect the store before editing or sending.",
    "error.sessionChanged": "Session changed; stopped sending.",
    "error.draftsChanged": "Draft list changed during sending; stopped.",
    "error.draftCheckpoint": "Local draft update was not confirmed. Reopen the list before retrying.",
    "error.dragChanged": "Drafts changed while dragging. Try again.",
    "error.listChanged": "Draft list changed. Try again.",
    "error.sessionShort": "Session changed.",
    "error.admissionPending": "An unresolved admission exists. Review the native inbox/history and retry using its saved ID, or discard the local first draft.",
    "retryAdmission": "Unresolved admission: retry uses the saved message ID. Review native inbox/history first.",
    "verifyAdmission": "Verify saved admission",
    "keepDraftUnlock": "Keep draft / clear missing receipt",
    "keepDraftWarning": "The saved ID was not found. This does not prove the message never ran. A later publish uses a new ID and could duplicate earlier work. Keep all drafts and clear only this receipt? No native message will be sent or cancelled now.",
    "keepDraftFound": "The saved message was found. Keep the receipt and use Verify saved admission instead.",
    "keepDraftDone": "All drafts kept; receipt cleared. No native message was sent. Review before publishing again.",
    "admissionQueued": "The exact saved message is pending in the native queue.",
    "admissionDelivered": "The exact saved message was delivered.",
    "admissionMissing": "The saved message was not found. The receipt and every draft were kept; no message was sent.",
    "admissionCheckpoint": "Remove only the confirmed first local draft and its receipt? Native messages will not be changed.",
    "admissionReconciled": "Confirmed local draft reconciled; no native message sent or cancelled.",
    "resolveAdmission": "Discard uncertain first draft",
    "resolveAdmissionHelp": "After reviewing native inbox/history, discard only the first local draft. This neither sends nor cancels a native message.",
    "resolvedAdmission": "Local draft discarded; native messages unchanged.",
    "resolveMismatchedAdmission": "The receipt does not match the first draft. Clear only the receipt after reviewing native history; all drafts are kept.",
    "resolvedMismatchedAdmission": "Uncertain receipt cleared; drafts unchanged.",
    "retryMissingTitle": "Reserved message not found",
    "retryMissingHelp": "The prior message may have been cancelled/deleted or never admitted. Retry only if you intend to send it again; model costs may apply.",
  },
  tr: {
    "title": "Queue Manager",
    "nativeUnavailable": "Native kuyruk alınamadı. Görünen kayıtlar son başarılı sorguya ait; iptal etmeden önce yenile.",
    "nativeUnknown": "Native kuyruk henüz doğrulanmadı.",
    "cancelRequested": "{count} iptal isteği yanıtlandı. Mesajlar çalışmaya geçmiş olabilir; güncel kuyruğu incele.",
    "cancelPartial": "Belirsiz sonuçtan önce {count} iptal isteği yanıtlandı.",
    "cancelSummary": "{count} iptal isteği yanıtlandı; {skipped} değişmiş veya bulunamadı; {remaining} işlenmedi. Native kuyruğu yenileyip incele.",
    "cancelProgress": "{sent} / {total} incelendi; {count} yanıtlandı; {skipped} atlandı; {remaining} kaldı.",
    "stopCancelling": "Mevcut istekten sonra dur",
    "stoppingCancel": "Mevcut iptal isteğinden sonra durduruluyor…",
    "sendLimit": "Bir gönderimdeki mesaj sayısı",
    "sendLimitAll": "Tüm taslaklar",
    "sendBatch": "İlk {count} mesajı gönder",
    "stopSending": "Mevcut mesajdan sonra dur",
    "stoppingSend": "Mevcut mesajdan sonra durduruluyor…",
    "sendingProgress": "{sent} / {total} işlendi",
    "publishCheckpoint": "{confirmed} native gönderim doğrulandı; {processed} yerel taslak temizlendi.",
    "sendingStopped": "{sent} / {total} mesaj sonrası gönderim durdu. Gönderilmeyen taslaklar ve kabul edilen native mesajlar korunur.",
    "nativeUpdated": "Son doğrulama: {time}",
    "nativeProtected": "Host yönetiminde / iptal edilemez",
    "nativeMatches": "{shown} / {total} bekleyen · {selected} seçili",
    "error.title": "Queue Manager hatası",
    "error.prefix": "Hata",
    "error.countEmpty": "Tekrar sayısı boş olamaz.",
    "error.countRange": "Tekrar sayısı 1-{max} olmalı.",
    "error.linesEmpty": "Liste boş. Her satıra bir mesaj yaz.",
    "error.importSize": "İçe aktarma 4 MiB boyut sınırını aşıyor.",
    "error.importEncoding": "İçe aktarılan dosya geçerli UTF-8 metni olmalıdır.",
    "error.linesMax": "Bir seferde en fazla {max} satır.",
    "error.draftsMax": "Bir oturumda en fazla {max} taslak tutulabilir.",
    "error.draftBytes": "Oturumun taslak metinleri 16 MiB sınırını aşıyor. Önce mevcut taslakları sil veya gönder.",
    "error.messageEmpty": "Mesaj boş olamaz.",
    "error.draftsLoading": "Taslaklar henüz yüklenmedi; yeniden dene.",
    "error.draftsInvalid": "Taslak depolaması geçersiz. Kayıtlı veri korundu. Düzenlemeden veya göndermeden önce depolamayı incele.",
    "error.sessionChanged": "Oturum değişti; gönderim durduruldu.",
    "error.draftsChanged": "Taslak gönderim sırasında değişti; gönderim durduruldu.",
    "error.draftCheckpoint": "Yerel taslak güncellemesi doğrulanamadı. Tekrar denemeden önce listeyi yeniden aç.",
    "error.dragChanged": "Liste sürükleme sırasında değişti. Yeniden dene.",
    "error.listChanged": "Liste değişti; tekrar dene.",
    "error.sessionShort": "Oturum değişti.",
    "error.admissionPending": "Belirsiz gönderim var. Native kuyruk ve geçmişi kontrol et; aynı kayıtlı kimlikle tekrar dene veya ilk yerel taslağı sil.",
    "retryAdmission": "Belirsiz gönderim: tekrar denemede aynı mesaj kimliği kullanılır. Önce kuyruk ve geçmişi kontrol et.",
    "verifyAdmission": "Kayıtlı gönderimi doğrula",
    "keepDraftUnlock": "Taslağı koru / bulunamayan kaydı temizle",
    "keepDraftWarning": "Kayıtlı mesaj kimliği bulunamadı. Bu, mesajın hiç çalışmadığını kanıtlamaz. Sonraki gönderim yeni kimlik kullanır ve eski işi tekrarlayabilir. Tüm taslaklar korunsun, yalnızca bu kayıt temizlensin mi? Şimdi hiçbir native mesaj gönderilmeyecek veya iptal edilmeyecek.",
    "keepDraftFound": "Kayıtlı mesaj bulundu. Kaydı koru ve Kayıtlı gönderimi doğrula seçeneğini kullan.",
    "keepDraftDone": "Tüm taslaklar korundu; kayıt temizlendi. Native mesaj gönderilmedi. Yeniden göndermeden önce incele.",
    "admissionQueued": "Aynı kayıtlı mesaj native kuyrukta bekliyor.",
    "admissionDelivered": "Aynı kayıtlı mesaj teslim edilmiş.",
    "admissionMissing": "Kayıtlı mesaj bulunamadı. Kayıt ve tüm taslaklar korundu; mesaj gönderilmedi.",
    "admissionCheckpoint": "Yalnızca doğrulanan ilk yerel taslak ve kaydı temizlensin mi? Native mesajlar değişmeyecek.",
    "admissionReconciled": "Doğrulanan yerel taslak temizlendi; native mesaj gönderilmedi veya iptal edilmedi.",
    "resolveAdmission": "Belirsiz ilk taslağı sil",
    "resolveAdmissionHelp": "Kuyruk ve geçmişi kontrol ettikten sonra yalnızca ilk yerel taslağı sil. Native mesaj gönderilmez veya iptal edilmez.",
    "resolvedAdmission": "Yerel taslak silindi; native mesajlar değişmedi.",
    "resolveMismatchedAdmission": "Kayıt ilk taslakla eşleşmiyor. Native geçmişi inceleyip yalnızca belirsiz kaydı temizle; tüm taslaklar korunur.",
    "resolvedMismatchedAdmission": "Belirsiz kayıt temizlendi; taslaklar değişmedi.",
    "retryMissingTitle": "Kayıtlı mesaj bulunamadı",
    "retryMissingHelp": "Önceki mesaj iptal edilmiş, silinmiş veya hiç kabul edilmemiş olabilir. Yalnızca gerçekten yeniden göndermek istiyorsan onayla; model ücreti oluşabilir.",
  },
};
const catalog = {};
for (const code of SUPPORTED_LANGUAGES) {
  catalog[code] = Object.freeze({
    ...UI_LABELS[code],
    ...DETAIL_LABELS[code],
    ...fallback[code],
    title: "Queue Manager",
    "panel.title": "Queue Manager",
    "command.open": UI_LABELS[code].open,
  });
}
const MESSAGES = Object.freeze(catalog);

function normalizeLocale(input) {
  const locale = String(input || "").trim().replace(/_/g, "-").toLowerCase();
  if (locale === "pt" || locale.startsWith("pt-")) return "pt-BR";
  if (locale === "zh" || locale.startsWith("zh-hans") || locale.startsWith("zh-cn") || locale.startsWith("zh-sg")) return "zh-CN";
  const primary = locale.split("-")[0];
  return SUPPORTED_LANGUAGES.includes(primary) ? primary : "en";
}

function resolveLocale(choice, hostLocale) {
  return choice && choice !== "auto" && SUPPORTED_LANGUAGES.includes(choice)
    ? choice : normalizeLocale(hostLocale);
}

function isRtl(locale) {
  return locale === "ar" || locale === "fa";
}

function translate(locale, key, params = {}) {
  const language = normalizeLocale(locale);
  const text = MESSAGES[language]?.[key] ?? MESSAGES.en[key] ?? key;
  return text.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (_, token) =>
    Object.prototype.hasOwnProperty.call(params, token) ? String(params[token]) : "{" + token + "}");
}
return { LANGUAGE_OPTIONS, SUPPORTED_LANGUAGES, REQUIRED_KEYS, MESSAGES, normalizeLocale, resolveLocale, isRtl, translate };
})();

// src/gui-experimental.mjs
const __oqmGUI = (() => {
/**
 * OpenCode v2 Desktop GUI Queue Manager.
 * Source entry for the official @opencode/plugin/gui/vite preset.
 * Vite emits one CommonJS bundle in dist/gui-experimental.cjs.
 * The Desktop host provides the shared GUI SDK, Effect and Solid runtime.
 * The npm consumer does not need Vite or any GUI build dependencies.
 */
const { Plugin, Panel, Command, Style, MenuItem } = require("@opencode/plugin/gui");
const { Schema } = require("effect");
const { batch, createEffect, createMemo, createSignal, onCleanup } = require("solid-js");
const { shiftSelected, moveSelectedToEdge, dropSelected } = __oqmOrder;
const { MAX_IMPORT_BYTES, draftPayloadFits, snapshotDraftRows, sameDraftRows, sameAdmissionReceipt, validQueueAdmission, awaitQueueRequest, assertNativeInbox, assertNativeMutationResponse, isCancelableUserPrompt, sameCancelablePrompt, snapshotCancelablePrompts, cancelConfirmedPrompts, CANCEL_NOT_STARTED, reserveQueueMessage, confirmQueueSubmission, findQueueAdmission } = __oqmCore;
const { LANGUAGE_OPTIONS, MESSAGES, isRtl, resolveLocale, translate } = __oqmI18n;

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
return definition;
})();

module.exports = { default: __oqmGUI };
