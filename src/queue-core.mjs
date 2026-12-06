/**
 * Queue Manager core operations. No OpenCode dependency; deliberately pure.
 * The UI stages edits here and uses the official native Inbox API to publish.
 */
export const MAX_BATCH = 500;
export const MAX_FILE_LINES = 1000;
export const MAX_IMPORT_BYTES = 4 * 1024 * 1024;
export const MAX_DRAFT_BYTES = 16 * 1024 * 1024;

/** A malformed persisted draft list is not an empty list or a valid edit.
 * Return a detached snapshot so callers cannot modify store-owned arrays.
 */
export function snapshotDraftRows(rows) {
  if (!Array.isArray(rows) || Array.from(rows).some(value=>typeof value!=="string")) {
    throw new Error("Draft storage is invalid; preserve the saved data and inspect the store before editing.");
  }
  return [...rows];
}

export function sameDraftRows(expected, actual) {
  return Array.isArray(expected) && Array.isArray(actual) &&
    expected.length===actual.length && Array.from(expected).every((value,index)=>typeof value==="string" && value===actual[index]);
}

/** Bound aggregate UTF-8 draft text (including repeated entries). Old
 * oversized stores remain readable and may be reduced or reordered.
 */
export function draftPayloadFits(next, previous = []) {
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

export function sameAdmissionReceipt(a,b) {
  if (a == null || b == null) return a == null && b == null;
  return validQueueAdmission(a) && validQueueAdmission(b) &&
    a.id===b.id && a.sessionID===b.sessionID && a.text===b.text;
}

export function normalizeCount(value, max = MAX_BATCH) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new Error(`Count must be an integer between 1 and ${max}.`);
  }
  return n;
}

export function repeatMessage(text, count) {
  const message = String(text ?? "").trim();
  if (!message) throw new Error("Message cannot be blank.");
  return Array(normalizeCount(count)).fill(message);
}

export function parseMessageLines(content, max = MAX_FILE_LINES) {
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

export function editAt(items, index, text) {
  assertIndex(items, index);
  const message = String(text ?? "").trim();
  if (!message) throw new Error("Message cannot be blank.");
  const next = [...items];
  next[index] = message;
  return next;
}

export function deleteAt(items, index) {
  assertIndex(items, index);
  const next = [...items];
  next.splice(index, 1);
  return next;
}

export function moveAt(items, from, to) {
  assertIndex(items, from);
  assertIndex(items, to);
  const next = [...items];
  const [entry] = next.splice(from, 1);
  next.splice(to, 0, entry);
  return next;
}

export function summarize(text, max = 90) {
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
export async function flushDrafts({ getNext, accept, dropAccepted }) {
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
export async function awaitQueueRequest(signal, request) {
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
export function assertNativeInbox(response, sessionID) {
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
export function isCancelableUserPrompt(item) {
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
export function sameCancelablePrompt(expected, live) {
  if (!isCancelableUserPrompt(expected) || !isCancelableUserPrompt(live) ||
      expected.id !== live.id || expected.sessionID !== live.sessionID ||
      expected.time.created !== live.time.created) return false;
  try { return JSON.stringify(expected.payload) === JSON.stringify(live.payload); }
  catch { return false; }
}

/** Capture the confirmed payload rather than a mutable client/store reference. */
export function snapshotCancelablePrompts(items) {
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
export const CANCEL_NOT_STARTED = Symbol("queue-manager-cancel-not-started");

/** Sequential cancellation. Each actual mutation needs its own freshly
 * validated native read. Cached mismatches may only skip a target, never
 * authorize a cancellation. No retry of an uncertain mutation.
 */
export async function cancelConfirmedPrompts({items, sessionID, list, cancel, shouldContinue=()=>true, onProgress=()=>{}}) {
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
export function newQueueMessageID() {
  const time=(BigInt(Date.now())*0x1000n).toString(16).slice(-12).padStart(12,"0");
  // getRandomValues is also available on browser contexts where randomUUID
  // is unavailable (e.g. a remote, non-secure HTTP GUI).
  const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16));
  return "msg_"+time+Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}
export function validQueueAdmission(receipt) {
  return !!receipt && typeof receipt==="object" && !Array.isArray(receipt) &&
    typeof receipt.sessionID==="string" && !!receipt.sessionID.trim() &&
    typeof receipt.text==="string" && !!receipt.text.trim() &&
    typeof receipt.id==="string" && /^msg_[0-9a-f]{44,48}$/.test(receipt.id);
}
export function reserveQueueMessage(existing, sessionID, text) {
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
export function assertNativeMutationResponse(response) {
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

export function matchesQueueAdmission(response, reservation) {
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
export async function confirmQueueSubmission({ reservation, submit, lookup, stillCurrent }) {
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
export async function findQueueAdmission(client, reservation, options = {}) {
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
