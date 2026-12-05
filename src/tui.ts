/**
 * OpenCode v2 native TUI plugin, accessible with /qm or Ctrl+P > Queue Manager.
 * Uses official session.prompt and session.inbox.* client methods.
 * All reordering/editing happens in a private draft list BEFORE publishing.
 */
import { Plugin } from "@opencode/plugin/tui";
import { open, stat } from "node:fs/promises";
import { constants, type Stats } from "node:fs";
import { resolve } from "node:path";
import {
  MAX_BATCH,
  MAX_IMPORT_BYTES,
  draftPayloadFits,
  snapshotDraftRows,
  sameDraftRows,
  sameAdmissionReceipt,
  validQueueAdmission,
  assertNativeInbox,
  awaitQueueRequest,
  deleteAt,
  editAt,
  reserveQueueMessage,
  confirmQueueSubmission,
  findQueueAdmission,
  isCancelableUserPrompt,
  snapshotCancelablePrompts,
  cancelConfirmedPrompts,
  moveAt,
  normalizeCount,
  parseMessageLines,
  repeatMessage,
  summarize,
} from "./queue-core.mjs";

type Admission = { id: string; sessionID: string; text: string };
type DraftState = { sessions: Record<string, string[]>; admissions?: Record<string, Admission> };

type MenuOption = { title: string; value: string; description?: string };
const MAX_DRAFTS = 2000;
const PAGE_SIZE = 50;

export default Plugin.define({
  id: "queue.manager.tui",
  setup(ctx) {
    const [drafts, rawUpdateDrafts] = ctx.storage.store("queue-manager.drafts.v1", {
      initial: { sessions: {}, admissions: {} } as DraftState,
    });

    const message = (title: string, body: string) => {
      if (!managerLifetime || !sessionID()) return;
      ctx.ui.toast.show({ title, message: body, variant: "info" });
    };

    async function reportError(error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      await alertDialog({ title: "Queue Manager - Error", message: detail });
    }

    let managerLifetime: AbortController | undefined;
    let managerSession: string | undefined;

    function routedSessionID(): string | undefined {
      try {
        const route = ctx.ui.router.current();
        return route?.type === "session" ? route.sessionID : undefined;
      } catch { return undefined; }
    }

    function sessionID(): string | undefined {
      const id = routedSessionID();
      if (managerLifetime && id !== managerSession) managerLifetime.abort();
      // Returning to the old route must not reauthorize an abandoned dialog.
      return managerLifetime?.signal.aborted ? undefined : id;
    }

    // The host owns modal dismissal. Do not race it and open another
    // modal on top of a still-visible old one. Reject stale results and
    // prevent every subsequent dialog/toast after the manager loses scope.
    async function scopedDialog<T>(work: () => T | Promise<T>): Promise<T | undefined> {
      const owner = managerLifetime;
      if (!owner || owner.signal.aborted || !sessionID()) return undefined;
      const response = await work();
      if (owner !== managerLifetime || owner.signal.aborted || !sessionID()) return undefined;
      return response;
    }

    async function confirmDialog(input: Parameters<typeof ctx.ui.dialog.confirm>[0]) {
      return (await scopedDialog(() => ctx.ui.dialog.confirm(input))) === true;
    }

    async function alertDialog(input: Parameters<typeof ctx.ui.dialog.alert>[0]): Promise<void> {
      await scopedDialog(() => ctx.ui.dialog.alert(input));
    }

    async function boundedManagerRequest<T>(timeout: number, request: (signal: AbortSignal) => T | Promise<T>): Promise<T> {
      const owner = managerLifetime;
      if (!owner || owner.signal.aborted || !sessionID()) throw new Error("Queue Manager session changed.");
      const controller = new AbortController();
      const cancel = () => controller.abort();
      owner.signal.addEventListener("abort", cancel, { once: true });
      const timer = setTimeout(cancel, timeout);
      try {
        return await awaitQueueRequest(controller.signal, () => {
          if (owner !== managerLifetime || owner.signal.aborted || !sessionID()) throw new Error("Queue Manager session changed.");
          return request(controller.signal);
        });
      } finally {
        clearTimeout(timer);
        owner.signal.removeEventListener("abort", cancel);
      }
    }

    function checkedRows(state: DraftState, id: string): string[] {
      const invalid = () => new Error("Draft or admission storage is unavailable or invalid; saved data was not changed.");
      if (!id || id in Object.prototype || !state || typeof state !== "object" || Array.isArray(state)) throw invalid();
      const sessions=state.sessions;
      if (!sessions || typeof sessions!=="object" || Array.isArray(sessions)) throw invalid();
      const admissions=state.admissions;
      // An old store may omit admissions. A malformed map or present receipt
      // is not an empty reservation; preserve it for manual inspection.
      if (admissions !== undefined) {
        if (!admissions || typeof admissions!=="object" || Array.isArray(admissions)) throw invalid();
        if (Object.prototype.hasOwnProperty.call(admissions,id)) {
          const receipt=admissions[id];
          if (!validQueueAdmission(receipt)) throw invalid();
        }
      }
      return snapshotDraftRows(Object.prototype.hasOwnProperty.call(sessions,id)?sessions[id]:[]);
    }

    function entries(id: string): string[] {
      return checkedRows(drafts,id);
    }

    // Some storage implementations may defer their callback while hydrating.
    // A callback that escaped this awaited operation must not edit a later
    // session or commit an old admission after the caller reported failure.
    async function updateDrafts(mutate: (state: DraftState) => void) {
      const id=sessionID();
      if (!id) throw new Error("Session changed; draft update cancelled.");
      checkedRows(drafts,id);
      let active=true, applied=false;
      try {
        await boundedManagerRequest(10000, signal => rawUpdateDrafts(state=>{
          if (!active || applied || signal.aborted) return;
          if (sessionID()!==id) throw new Error("Session changed; draft update cancelled.");
          checkedRows(state,id);
          mutate(state);
          applied=true;
        }));
      } finally { active=false; }
      if (!applied) throw new Error("Local draft update was not confirmed; reopen the queue before retrying.");
    }

    async function storeEntries(id: string, list: string[], expected = entries(id)) {
      if (list.length > MAX_DRAFTS && list.length > expected.length) throw new Error("At most " + MAX_DRAFTS + " drafts per session.");
      if (!draftPayloadFits(list,expected)) throw new Error("Draft text exceeds 16 MiB per session. Remove or send existing drafts first.");
      const next=snapshotDraftRows(list);
      await updateDrafts((state) => {
        if (sessionID() !== id) throw new Error("Session changed; draft edit cancelled.");
        if (state.admissions?.[id]) throw new Error("Resolve the pending admission before editing drafts.");
        const current=Object.prototype.hasOwnProperty.call(state.sessions,id)?state.sessions[id]:[];
        if (!sameDraftRows(expected,current)) {
          throw new Error("Drafts changed; reopen the list before editing.");
        }
        state.sessions[id] = [...next];
      });
      if(sessionID()!==id||drafts.admissions?.[id]||!sameDraftRows(next,entries(id))) {
        throw new Error("Local draft update was not confirmed. Reopen the list before retrying.");
      }
    }

    async function nativeRequest<T>(timeout: number, request: (signal: AbortSignal) => Promise<T>, id=sessionID()): Promise<T> {
      const response=await boundedManagerRequest(timeout, signal=>{
        if(!id||sessionID()!==id)throw new Error("Session changed before native request.");
        return request(signal);
      });
      if(!id||sessionID()!==id)throw new Error("Session changed after native request; inspect the original session before retrying.");
      return response;
    }

    async function syncPending(id: string, acknowledged = true) {
      // Refresh is presentation-only; a lost UI sync must not turn a committed
      // admission/cancel acknowledgement into a false mutation failure.
      if(sessionID()!==id)return;
      try { await nativeRequest(10000,async () => { await ctx.data.session.pending.sync(id); },id); }
      catch { if(sessionID()===id) message("Refresh pending", acknowledged ? "Native operation was acknowledged; the terminal queue display could not be refreshed." : "Native state is uncertain and the terminal queue display could not be refreshed. Reopen the original session."); }
    }

    async function listNative(id: string) {
      const rows = await nativeRequest(10000,signal=>ctx.client.session.inbox.list({ sessionID: id }, { signal }),id);
      return assertNativeInbox(rows,id);
    }

    async function choose(title: string, options: MenuOption[]): Promise<string | undefined> {
      return scopedDialog(() => ctx.ui.dialog.select({ title, options }));
    }

    async function getText(title: string, placeholder: string): Promise<string | undefined> {
      const text = await scopedDialog(() => ctx.ui.dialog.prompt({ title, placeholder }));
      return typeof text === "string" && text.trim() ? text.trim() : undefined;
    }

    async function createRepeated(id: string) {
      const expected=entries(id);
      const choice = await choose("Repeat count", [
        ...[10, 25, 50, 100, 200].map((n) => ({ title: String(n), value: String(n) })),
        { title: "Custom (1-500)", value: "custom" },
      ]);
      if (!choice) return;
      let count: number;
      try {
        const raw = choice === "custom" ? await getText("How many?", "e.g. 150") : choice;
        if (!raw) return;
        count = normalizeCount(raw);
      } catch (error) {
        return reportError(error);
      }
      const preset = await choose("Choose message", [
        { title: "devam et", value: "devam et" },
        { title: "continue", value: "continue" },
        { title: "testleri çalıştır ve hataları düzelt", value: "testleri çalıştır ve hataları düzelt" },
        { title: "Custom message", value: "custom" },
      ]);
      if (!preset) return;
      const text = preset === "custom" ? await getText("Message to repeat", "your prompt") : preset;
      if (!text) return;
      const confirmed = await confirmDialog({
        title: "Create repeated draft items?",
        message: `Stage ${count} copies of '${summarize(text, 55)}'? No prompts will be sent yet.`,
        label: { confirm: "Stage", cancel: "Cancel" },
      });
      if (!confirmed || sessionID()!==id) return;
      await storeEntries(id, [...expected, ...repeatMessage(text, count)],expected);
      if(sessionID()!==id)return;
      message("Draft ready", `${count} items added. Use 'Publish drafts' to send them to the native queue.`);
    }

    async function readImportFile(filename: string, signal: AbortSignal): Promise<string> {
      const assertActive=()=>{ if(signal.aborted) throw new Error("Import cancelled or timed out."); };
      const sameFile=(a:Stats,b:Stats)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
      assertActive();
      const initial = await stat(filename);
      assertActive();
      if (!initial.isFile()) throw new Error("Choose a regular text file.");
      if (initial.size > MAX_IMPORT_BYTES) throw new Error("Import exceeds the 4 MiB size limit.");
      // Nonblocking open on POSIX also avoids hanging on a path replaced
      // with a FIFO between stat and open. Verify the opened identity below.
      const flags=constants.O_RDONLY | (process.platform==="win32" ? 0 : constants.O_NONBLOCK || 0);
      const handle = await open(filename,flags);
      try {
        assertActive();
        const info=await handle.stat();
        if(!info.isFile()||info.size>MAX_IMPORT_BYTES)throw new Error("Choose a regular text file no larger than 4 MiB.");
        if(!sameFile(initial,info))throw new Error("Import file changed during open; choose it again.");
        assertActive();
        // Allocate only the observed size plus one byte to detect growth.
        const bytes=Buffer.allocUnsafe(info.size+1);
        let offset=0;
        while(offset<bytes.length){
          assertActive();
          const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
          assertActive();
          if(!bytesRead)break;
          offset+=bytesRead;
        }
        if(offset>MAX_IMPORT_BYTES)throw new Error("Import exceeds the 4 MiB size limit.");
        if(offset!==info.size||!sameFile(info,await handle.stat())||!sameFile(info,await stat(filename)))throw new Error("Import file changed during reading; choose it again.");
        assertActive();
        try { return new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,offset)); }
        catch { throw new Error("Import must be a valid UTF-8 text file."); }
      }finally{await handle.close();}
    }

    async function importFile(id: string) {
      const filename = await getText("Import UTF-8 .txt file (one message per line)", "C:\\path\\messages.txt");
      if (!filename) return;
      try {
        const path = resolve(filename.replace(/^~(?=[/\\])/, process.env.HOME ?? process.env.USERPROFILE ?? "~"));
        if(sessionID()!==id)return;
        const content = await boundedManagerRequest(15000,signal=>readImportFile(path,signal));
        if(sessionID()!==id)return;
        const lines = parseMessageLines(content);
        const expected=entries(id);
        const ok = await confirmDialog({
          title: "Import message list",
          message: `Stage ${lines.length} messages from ${path}?`,
          label: { confirm: "Import", cancel: "Cancel" },
        });
        if (!ok || sessionID()!==id) return;
        await storeEntries(id, [...expected, ...lines],expected);
        if(sessionID()!==id)return;
        message("Imported", `${lines.length} messages staged. Nothing has been submitted to OpenCode yet.`);
      } catch (error) {
        if(sessionID()===id) await reportError(error);
      }
    }

    async function addOne(id: string) {
      const expected=entries(id);
      const value = await getText("Add one draft message", "Your prompt");
      if (!value || sessionID()!==id) return;
      await storeEntries(id, [...expected, value],expected);
      if(sessionID()!==id)return;
      message("Added", "Message appended to the draft list.");
    }

    type PageState={query:string;page:number};
    function pageOf<T>(rows: T[],state: PageState,searchText:(row:T)=>string){
      const query=state.query.trim().toLocaleLowerCase();
      const matches=rows.map((row,index)=>({row,index})).filter(({row})=>!query||searchText(row).toLocaleLowerCase().includes(query));
      const pages=Math.max(1,Math.ceil(matches.length/PAGE_SIZE));
      state.page=Math.max(0,Math.min(state.page,pages-1));
      return {visible:matches.slice(state.page*PAGE_SIZE,(state.page+1)*PAGE_SIZE),total:matches.length,pages};
    }
    function pageControls(state:PageState,pages:number):MenuOption[]{
      return [
        {title:state.query?"Change search: "+summarize(state.query,40):"Search",value:"nav:search"},
        ...(state.query?[{title:"Clear search",value:"nav:reset"}]:[]),
        ...(state.page>0?[{title:"Previous page",value:"nav:prev"}]:[]),
        ...(state.page+1<pages?[{title:"Next page",value:"nav:next"}]:[]),
        {title:"Refresh",value:"nav:refresh"},
        {title:"Back",value:"back"},
      ];
    }
    async function handlePageNavigation(id:string,choice:string,state:PageState):Promise<boolean>{
      if(!choice.startsWith("nav:"))return false;
      if(choice==="nav:search"){
        const next=await getText("Search messages",state.query||"Enter text or ID");
        if(next&&sessionID()===id){state.query=next;state.page=0;}
      }else if(choice==="nav:reset"){state.query="";state.page=0;}
      else if(choice==="nav:prev")state.page--;
      else if(choice==="nav:next")state.page++;
      return true;
    }
    async function manageDrafts(id: string) {
      const state:PageState={query:"",page:0};
      for (;;) {
        if (sessionID() !== id) return;
        const list = entries(id);
        if (!list.length) return alertDialog({ title: "Drafts", message: "Draft list is empty." });
        const {visible,total,pages}=pageOf(list,state,text=>text);
        const selected = await choose(`Drafts (${total}/${list.length}) · page ${state.page+1}/${pages}`, [
          ...visible.map(({row:text,index}) => ({
            title: `${String(index + 1).padStart(3, "0")}. ${summarize(text)}`,
            value: "draft:"+index,
          })),
          ...pageControls(state,pages),
        ]);
        if (!selected || selected === "back" || sessionID()!==id) return;
        if(await handlePageNavigation(id,selected,state))continue;
        if(!selected.startsWith("draft:"))continue;
        const i = Number(selected.slice(6));
        if(!visible.some(row=>row.index===i))continue;
        const action = await choose(`Draft #${i + 1}`, [
          { title: "View message", value: "view" },
          { title: "Replace text", value: "edit" },
          { title: "Move up", value: "up" },
          { title: "Move down", value: "down" },
          { title: "Move to top", value: "top" },
          { title: "Move to bottom", value: "bottom" },
          { title: "Duplicate", value: "duplicate" },
          { title: "Delete", value: "delete" },
          { title: "Back", value: "back" },
        ]);
        if (!action || action === "back") continue;
        if (sessionID()!==id) return;
        try {
          if (sessionID()!==id)return;
          if(action==="view"){
            await alertDialog({title:"Draft #"+(i+1),message:list[i].slice(0,8000)+(list[i].length>8000?"\n… (preview truncated)":"")});
          } else if (action === "edit") {
            const next = await getText(`Replace draft #${i + 1}`, summarize(list[i], 65));
            if (next) await storeEntries(id, editAt(list, i, next), list);
          } else if (action === "delete") {
            await storeEntries(id, deleteAt(list, i), list);
          } else if (action === "duplicate") {
            const next = [...list];
            next.splice(i + 1, 0, list[i]);
            await storeEntries(id, next, list);
          } else {
            const target = {
              up: Math.max(0, i - 1),
              down: Math.min(list.length - 1, i + 1),
              top: 0,
              bottom: list.length - 1,
            }[action];
            if (target !== undefined) await storeEntries(id, moveAt(list, i, target), list);
          }
        } catch (error) {
          await reportError(error);
        }
      }
    }

    async function draftSort(id: string) {
      const snapshot = entries(id);
      const action = await choose("Reorder draft list", [
        { title: "Reverse order", value: "reverse" },
        { title: "Sort A-Z", value: "asc" },
        { title: "Sort Z-A", value: "desc" },
      ]);
      if (!action || sessionID()!==id) return;
      if (!sameDraftRows(snapshot,entries(id))) throw new Error("Drafts changed while the reorder menu was open.");
      const list = [...snapshot];
      if (action === "reverse") list.reverse();
      else list.sort((a, b) => a.localeCompare(b, "tr"));
      if (action === "desc") list.reverse();
      await storeEntries(id, list, snapshot);
      message("Sorted", "Only the local draft order was changed.");
    }

    async function clearDrafts(id: string) {
      const snapshot = entries(id);
      const count = snapshot.length;
      if (!count) return;
      const ok = await confirmDialog({
        title: "Clear draft list?",
        message: `Delete ${count} draft entries? Native OpenCode pending prompts are NOT affected.`,
        label: { confirm: "Clear drafts", cancel: "Cancel" },
      });
      if (ok && sessionID()===id) await storeEntries(id, [], snapshot);
    }

    async function publishDrafts(id: string) {
      const snapshot = entries(id);
      if (!snapshot.length) return;
      const previous = drafts.admissions?.[id] ? {...drafts.admissions[id]} : undefined;
      if (previous && (previous.sessionID!==id || previous.text!==snapshot[0])) {
        throw new Error("Saved admission does not match the first draft. Review/resolve the receipt without resending.");
      }
      const choice=await choose("Messages in this batch",[{title:`All ${snapshot.length} drafts`,value:"all"},...[25,50,100,200].filter(n=>n<snapshot.length).map(n=>({title:`First ${n} drafts`,value:String(n)}))]);
      if(!choice||sessionID()!==id)return;
      const limit=choice==="all"?snapshot.length:Number(choice);
      if(!Number.isSafeInteger(limit)||limit<1||limit>snapshot.length)return;
      const ok = await confirmDialog({
        title: "Publish to OpenCode native queue?",
        message: `Send ${limit} of ${snapshot.length} messages to this session? They can execute and incur provider costs.${previous ? "\nUnresolved admission: retry uses the same native message ID. Review history first." : ""}`,
        label: { confirm: "Publish", cancel: "Cancel" },
      });
      if (!ok || sessionID() !== id) return;
      let accepted = 0, confirmed = 0;
      try {
        while(accepted < limit) {
          if(sessionID() !== id) throw new Error("Session changed; publish stopped.");
          const rows=entries(id);
          const expected=snapshot.slice(accepted);
          const same=(list:string[])=>sameDraftRows(expected,list);
          if(!same(rows)) throw new Error("Drafts changed; inspect the queue.");
          let receipt: Admission | undefined;
          let retrying = false;
          await updateDrafts(state=>{
            if(sessionID()!==id) throw new Error("Session changed; publish stopped.");
            if(!same(state.sessions[id]??[])) throw new Error("Drafts changed.");
            const admissions=state.admissions??(state.admissions={});
            // Do not adopt a receipt created by another sender after confirmation.
            if(!sameAdmissionReceipt(admissions[id],accepted===0?previous:undefined)) throw new Error("Admission reservation changed; reopen the queue.");
            retrying=!!admissions[id];
            receipt=reserveQueueMessage(admissions[id],id,expected[0]);
            // Never share the immutable operation identity with the mutable store.
            admissions[id]={...receipt};
          });
          if(!receipt || sessionID()!==id || !sameAdmissionReceipt(drafts.admissions?.[id],receipt)) throw new Error("Admission reservation changed.");
          const reserved: Admission=receipt;

          let found=false;
          if(retrying){
            const result=await nativeRequest(10000,signal=>findQueueAdmission(ctx.client,reserved,{signal}),id);
            if(sessionID()!==id || !sameAdmissionReceipt(drafts.admissions?.[id],reserved)) throw new Error("Session or reservation changed.");
            found=result!=="missing";
            if(!found){
              const retry=await confirmDialog({title:"Reserved message is absent",message:reserved.id+"\nThe previous message may have been cancelled/deleted or never admitted. Sending again may start model work. Retry only if intended.",label:{confirm:"Retry",cancel:"Keep reservation"}});
              if(!retry){await syncPending(id,false);return;}
              if(sessionID()!==id||!sameAdmissionReceipt(drafts.admissions?.[id],reserved)||!same(entries(id)))throw new Error("Drafts or session changed.");
              found=(await nativeRequest(10000,signal=>findQueueAdmission(ctx.client,reserved,{signal}),id))!=="missing";
            }
          }
          if(sessionID()!==id || !sameAdmissionReceipt(drafts.admissions?.[id],reserved) || !same(entries(id))) throw new Error("Drafts or session changed.");
          if(!found){
            const outcome=await confirmQueueSubmission({
              reservation:reserved,
              stillCurrent:()=>{
                try {return sessionID()===id&&sameAdmissionReceipt(drafts.admissions?.[id],reserved)&&same(entries(id));}
                catch{return false;}
              },
              submit:()=>nativeRequest(20000,signal=>{
                if(!sameAdmissionReceipt(drafts.admissions?.[id],reserved)||!same(entries(id)))throw new Error("Drafts or receipt changed before sending.");
                return ctx.client.session.prompt({sessionID:id,id:reserved.id,text:reserved.text,delivery:"queue",metadata:{opencode_queue_manager_admission:reserved.id}},{signal});
              },id),
              lookup:(saved:Admission)=>nativeRequest(10000,signal=>findQueueAdmission(ctx.client,saved,{signal}),id),
            });
            if(outcome!=="confirmed")throw new Error("Admission was not started; the saved receipt was kept.");
          }
          confirmed++;
          if(sessionID()!==id)throw new Error("Session changed after admission. The receipt is retained for review.");
          await updateDrafts(state=>{
            if(sessionID()!==id) throw new Error("Session changed after admission. The receipt is retained for review.");
            if(!sameAdmissionReceipt(state.admissions?.[id],reserved) || !same(state.sessions[id]??[])) throw new Error("Drafts changed after admission.");
            state.sessions[id] = expected.slice(1);
            delete state.admissions[id];
          });
          if(sessionID()!==id||drafts.admissions?.[id]||entries(id).length!==expected.length-1||entries(id).some((v,i)=>v!==expected[i+1]))throw new Error("Local checkpoint was not confirmed.");
          accepted++;
        }
      } catch(error) {
        if(sessionID()===id){
          message("Partial publish",`${confirmed} native admissions confirmed; ${accepted} local drafts reconciled. Review native inbox/history before retry.`);
          // The host may have admitted a message even when the reply or local
          // checkpoint failed. Refresh presentation without retrying mutations.
          await syncPending(id,false);
          if(sessionID()===id)await reportError(error);
        }
        return;
      }
      await syncPending(id);
      if(sessionID()===id)message("Published",`${confirmed} native admissions confirmed; ${accepted} local drafts reconciled. Remaining: ${entries(id).length}.`);
    }

    async function verifyAdmission(id: string) {
      const receipt=drafts.admissions?.[id]?{...drafts.admissions[id]}:undefined;
      if(!receipt||sessionID()!==id)return;
      if(receipt.sessionID!==id)throw new Error("Receipt belongs to a different session.");
      const rows=entries(id);
      const same=(value:Admission|undefined)=>sameAdmissionReceipt(value,receipt);
      const state=await nativeRequest(10000,signal=>findQueueAdmission(ctx.client,receipt,{signal}),id);
      if(sessionID()!==id||!same(drafts.admissions?.[id]))throw new Error("Session or receipt changed.");
      if(state==="missing")return alertDialog({title:"Admission not found",message:"The receipt and every draft were kept. No native message was sent."});
      const detail=state==="pending"?"Exact message is still pending in the native queue.":"Exact message was delivered.";
      if(rows[0]!==receipt.text)return alertDialog({title:"Admission verified",message:detail+"\nThe receipt does not match the first draft. All local drafts were kept."});
      const ok=await confirmDialog({title:"Reconcile confirmed admission?",message:detail+"\n"+receipt.id+"\nRemove only the confirmed first local draft and its receipt? No native message will be sent or cancelled.",label:{confirm:"Reconcile local draft",cancel:"Keep receipt"}});
      if(!ok||sessionID()!==id)return;
      if(!same(drafts.admissions?.[id]))throw new Error("Receipt changed.");
      const verified=await nativeRequest(10000,signal=>findQueueAdmission(ctx.client,receipt,{signal}),id);
      if(sessionID()!==id)return;
      if(verified==="missing")return alertDialog({title:"Admission not found",message:"The receipt and drafts were kept; no native message was sent."});
      await updateDrafts(state=>{
        const current=state.sessions[id]??[];
        if(sessionID()!==id||!same(state.admissions?.[id])||current.length!==rows.length||current.some((v,i)=>v!==rows[i]))throw new Error("Session, receipt or drafts changed.");
        state.sessions[id]=current.slice(1);delete state.admissions![id];
      });
      if(sessionID()!==id||drafts.admissions?.[id]||!sameDraftRows(rows.slice(1),entries(id)))throw new Error("Local checkpoint was not confirmed.");
      await syncPending(id);
      if(sessionID()===id)message("Admission reconciled","Confirmed local draft removed. No native message was sent or cancelled.");
    }

    async function resolveAdmission(id: string) {
      const receipt=drafts.admissions?.[id]?{...drafts.admissions[id]}:undefined;
      if(!receipt) return;
      const rows=entries(id);
      const matched=receipt.sessionID===id&&rows[0]===receipt.text;
      const ok=await confirmDialog({
        title:"Discard uncertain first draft?",
        message:receipt.id+"\n"+(matched?"After reviewing native inbox/history, remove only the local first draft. No native message is sent or cancelled.":"The receipt no longer matches the first draft. Clear only the receipt after reviewing native history; every draft is preserved."),
        label:{confirm:"Discard local draft",cancel:"Keep reservation"},
      });
      if(!ok||sessionID()!==id)return;
      await updateDrafts(state=>{
        if(sessionID()!==id) throw new Error("Session changed; receipt was retained.");
        const current=state.sessions[id]??[];
        if(!sameAdmissionReceipt(state.admissions?.[id],receipt)||current.length!==rows.length||current.some((value,index)=>value!==rows[index]))throw new Error("Drafts changed.");
        if(matched) state.sessions[id]=current.slice(1);
        delete state.admissions[id];
      });
      if(sessionID()!==id||drafts.admissions?.[id]||!sameDraftRows(matched?rows.slice(1):rows,entries(id)))throw new Error("Local checkpoint was not confirmed.");
      message("Receipt cleared",matched?"Local first draft discarded; native messages unchanged.":"Drafts preserved; native messages unchanged.");
    }

    async function keepDraftAndUnlock(id: string) {
      const receipt=drafts.admissions?.[id]?{...drafts.admissions[id]}:undefined;
      const rows=entries(id);
      if(!receipt||sessionID()!==id||receipt.sessionID!==id||rows[0]!==receipt.text)return;
      const lookup=()=>nativeRequest(10000,signal=>findQueueAdmission(ctx.client,receipt,{signal}),id);
      const unchanged=()=>sessionID()===id&&sameAdmissionReceipt(drafts.admissions?.[id],receipt)&&sameDraftRows(rows,entries(id));
      const first=await lookup();
      if(!unchanged())throw new Error("Session, receipt or drafts changed.");
      if(first!=="missing")return alertDialog({title:"Saved message found",message:"Keep the receipt and use Verify saved admission instead."});
      const ok=await confirmDialog({
        title:"Keep draft and clear missing receipt?",
        message:receipt.id+"\nThe saved ID was not found. This does not prove the message never ran. A later publish uses a new ID and could duplicate earlier work. Keep all drafts and clear only this receipt? No native message will be sent or cancelled now.",
        label:{confirm:"Keep draft / clear receipt",cancel:"Keep reservation"},
      });
      if(!ok||sessionID()!==id)return;
      if(!unchanged())throw new Error("Session, receipt or drafts changed.");
      const second=await lookup();
      if(!unchanged())throw new Error("Session, receipt or drafts changed.");
      if(second!=="missing")return alertDialog({title:"Saved message found",message:"Receipt and drafts were kept. Use Verify saved admission instead."});
      await updateDrafts(state=>{
        if(sessionID()!==id||!sameAdmissionReceipt(state.admissions?.[id],receipt)||!sameDraftRows(rows,state.sessions[id]))throw new Error("Session, receipt or drafts changed.");
        delete state.admissions![id];
      });
      if(sessionID()!==id||drafts.admissions?.[id]||!sameDraftRows(rows,entries(id)))throw new Error("Local checkpoint was not confirmed.");
      message("Receipt cleared","All drafts kept; no native message was sent. Review before publishing again.");
    }

    async function nativeInbox(id: string) {
      const state:PageState={query:"",page:0};
      for (;;) {
        if (sessionID() !== id) return;
        const all = await listNative(id);
        if(sessionID()!==id)return;
        if (!all.length) return alertDialog({ title: "Native inbox", message: "No pending items." });
        const preview=(item:typeof all[number])=>item.type==="user"||item.type==="synthetic"?String(item.payload?.text??""):"["+item.type+"]";
        const {visible,total,pages}=pageOf(all,state,item=>[preview(item),item.id,item.type,item.delivery].join(" "));
        const selection = await choose(`Native inbox (${total}/${all.length}) · page ${state.page+1}/${pages}`, [
          ...visible.map(({row:item,index}) => ({
            title: `${String(index + 1).padStart(3, "0")}. ${summarize(preview(item))}`,
            value: "item:"+item.id,
            description: item.delivery+(isCancelableUserPrompt(item)?"":" · Protected"),
          })),
          ...pageControls(state,pages),
        ]);
        if (!selection || selection === "back" || sessionID()!==id) return;
        if(await handlePageNavigation(id,selection,state))continue;
        if(!selection.startsWith("item:"))continue;
        const item = visible.find(({row})=>row.id===selection.slice(5))?.row;
        if (!item) continue;
        const decision = await choose(`Pending item (${item.type})`, [
          {title:"View message / ID",value:"view"},
          ...(isCancelableUserPrompt(item)?[{ title: "Cancel this pending item", value: "cancel" }]:[]),
          { title: "Back", value: "back" },
        ]);
        if(sessionID()!==id)return;
        if(decision==="view"){
          const text=preview(item);
          await alertDialog({title:item.id,message:item.type+" · "+item.delivery+(isCancelableUserPrompt(item)?"":" · Protected")+"\n\n"+text.slice(0,8000)+(text.length>8000?"\n… (preview truncated)":"")});
          continue;
        }
        if (decision !== "cancel" || !isCancelableUserPrompt(item)) continue;
        const expected=snapshotCancelablePrompts([item])[0];
        if (!expected) continue;
        const confirmed = await confirmDialog({
          title: "Cancel pending item?",
          message: item.id+"\n"+summarize(preview(item),200)+"\nThis cannot stop a message already being executed; only still-pending items can be cancelled.",
          label: { confirm: "Cancel item", cancel: "Keep" },
        });
        if (confirmed) {
          try {
            if (sessionID() !== id) return;
            const outcome=await cancelConfirmedPrompts({
              items:[expected],sessionID:id,
              list:()=>listNative(id),
              cancel:(target:typeof expected)=>nativeRequest(20000,signal=>ctx.client.session.inbox.cancel({sessionID:id,inboxID:target.id},{signal}),id),
              shouldContinue:()=>sessionID()===id,
            });
            if(sessionID()!==id)return;
            if(outcome.skipped)message("Pending item changed","The selected item changed or is no longer pending; no cancellation was sent.");
            await syncPending(id);
          } catch (error) {
            if(sessionID()===id){
              await syncPending(id,false);
              if(sessionID()===id)await reportError(error);
            }
          }
        }
      }
    }

    async function clearNativeUserPrompts(id: string) {
      if(sessionID()!==id)return;
      const all = await listNative(id);
      if(sessionID()!==id)return;
      const pending = snapshotCancelablePrompts(all);
      if (!pending.length) return alertDialog({ title: "Native inbox", message: "No queued user prompts to cancel." });
      const ok = await confirmDialog({
        title: "Cancel ALL native queued user prompts?",
        message: `Cancel ${pending.length} queued USER prompts? Synthetic, move and compaction entries will be kept. This does not stop active execution.`,
        label: { confirm: "Cancel queued prompts", cancel: "Keep all" },
      });
      if (!ok) return;
      let done = 0;
      try {
        if (sessionID() !== id) return;
        const outcome=await cancelConfirmedPrompts({
          items:pending,sessionID:id,
          list:()=>listNative(id),
          cancel:(item:typeof pending[number])=>nativeRequest(20000,signal=>ctx.client.session.inbox.cancel({sessionID:id,inboxID:item.id},{signal}),id),
          shouldContinue:()=>sessionID()===id,
          onProgress:(progress:{acknowledged:number})=>{done=progress.acknowledged;}
        });
        await syncPending(id);
        if(sessionID()===id)message("Cancellation acknowledged", `${outcome.acknowledged} requests acknowledged; ${outcome.skipped} changed/absent; ${outcome.total-outcome.processed} not processed. Inspect the native queue.`);
      } catch (error) {
        if(sessionID()===id){
          message("Partial clear", `${done} cancellation requests acknowledged before an uncertain result.`);
          await syncPending(id,false);
          if(sessionID()===id)await reportError(error);
        }
      }
    }

    let managerOpen = false;
    async function openManager() {
      if (managerOpen) return;
      const id = routedSessionID();
      if (!id) return ctx.ui.dialog.alert({ title: "Queue Manager", message: "Open a session in the OpenCode v2 terminal UI first, then run /qm." });
      managerOpen = true;
      const lifetime = new AbortController();
      managerSession = id;
      managerLifetime = lifetime;
      // Observe route changes even while a native request or dialog is pending.
      // This timer exists only while the manager is open; it makes no host calls.
      const routeWatch = setInterval(() => {
        if (routedSessionID() !== id) lifetime.abort();
      }, 150);
      const stopRouteWatch = () => clearInterval(routeWatch);
      lifetime.signal.addEventListener("abort", stopRouteWatch, {once:true});
      routeWatch.unref?.();
      try {
        for (;;) {
          if (sessionID() !== id) return;
          // A corrupt local store must not hide the independently owned
          // native inbox. Keep all local editing and publishing unavailable.
          let draftRows: string[] | undefined;
          let receipt: Admission | undefined;
          try {
            draftRows=entries(id);
            const saved=drafts.admissions?.[id];
            receipt=saved?{...saved}:undefined;
          } catch { draftRows=undefined; receipt=undefined; }
          const draftCount=draftRows?.length ?? "?";
          let pendingCount: number | string = "?";
          try {
            pendingCount = (await listNative(id)).length;
          } catch {
            // Local drafts remain usable if the native inbox is temporarily unavailable.
          }
          if (sessionID() !== id) return;
          const options: MenuOption[] = [];
          if (draftRows === undefined) {
            options.push({title:"Draft storage unavailable - details",value:"draft-storage-error"});
          } else {
            // A saved admission freezes the local list until explicitly
            // reconciled. Keep verification/recovery separate from resend.
            if (!receipt) {
              options.push(
                {title:"Repeat 10 / 25 / 50 / 100 / 200 / custom",value:"repeat"},
                {title:"Add one draft message",value:"one"},
                {title:"Import lines from .txt",value:"import"},
                {title:`Manage draft list (${draftCount}) - edit, reorder, delete`,value:"drafts"},
                {title:"Reverse / sort draft list",value:"sort"},
                {title:"Clear draft list",value:"clear-drafts"}
              );
            }
            const matchesFirst=receipt?.sessionID===id && receipt.text===draftRows[0];
            if (draftRows.length && (!receipt || matchesFirst)) {
              options.push({title:`Publish drafts to OpenCode native queue (${draftCount})${receipt?" / retry reserved ID":""}`,value:"publish"});
            }
            if (receipt) {
              if (receipt.sessionID===id) options.push({title:"Verify saved admission (no resend)",value:"verify-admission"});
              if (matchesFirst) options.push({title:"Keep draft / clear missing receipt",value:"keep-draft"});
              options.push({title:"Resolve uncertain admission / discard local first draft",value:"resolve-admission"});
            }
          }
          options.push(
            {title:`View / cancel native pending messages (${pendingCount})`,value:"native"},
            {title:"Clear native queued user prompts",value:"clear-native"},
            {title:"Close",value:"exit"}
          );
          const item = await choose(`Queue Manager | ${draftCount} drafts | ${pendingCount} native pending`,options);
          if (!item || item === "exit" || sessionID() !== id) return;
          if (!options.some(option=>option.value===item)) continue;
          try {
          if (item === "draft-storage-error") await alertDialog({title:"Draft storage unavailable",message:"Saved drafts or admission records could not be read safely. No local data was modified. Native inbox review and cancellation remain available. Inspect the store before editing or publishing."});
          if (item === "repeat") await createRepeated(id);
          if (item === "one") await addOne(id);
          if (item === "import") await importFile(id);
          if (item === "drafts") await manageDrafts(id);
          if (item === "sort") await draftSort(id);
          if (item === "publish") await publishDrafts(id);
          if (item === "verify-admission") await verifyAdmission(id);
          if (item === "keep-draft") await keepDraftAndUnlock(id);
          if (item === "resolve-admission") await resolveAdmission(id);
          if (item === "native") await nativeInbox(id);
          if (item === "clear-drafts") await clearDrafts(id);
          if (item === "clear-native") await clearNativeUserPrompts(id);
          } catch(error) { if(sessionID()===id)await reportError(error); }
        }
      } catch (error) {
        if (sessionID() === id) await reportError(error);
      } finally {
        lifetime.signal.removeEventListener("abort", stopRouteWatch);
        stopRouteWatch();
        lifetime.abort();
        if (managerLifetime === lifetime) {
          managerLifetime = undefined;
          managerSession = undefined;
        }
        managerOpen = false;
      }
    }

    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "queue.manager.open",
          title: "Queue Manager",
          group: "Queue Manager",
          palette: true,
          slash: { name: "qm" },
          run: openManager,
        },
      ],
    }));
  },
});
