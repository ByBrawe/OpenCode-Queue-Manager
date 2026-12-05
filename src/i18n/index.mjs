import { UI_LABELS, UI_KEYS } from "./labels.mjs";
import { DETAIL_LABELS, DETAIL_KEYS } from "./details.mjs";

export const LANGUAGE_OPTIONS = Object.freeze([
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

export const SUPPORTED_LANGUAGES = Object.freeze(LANGUAGE_OPTIONS.filter((entry) => entry.code !== "auto").map((entry) => entry.code));
export const REQUIRED_KEYS = Object.freeze([...UI_KEYS, ...DETAIL_KEYS]);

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
export const MESSAGES = Object.freeze(catalog);

export function normalizeLocale(input) {
  const locale = String(input || "").trim().replace(/_/g, "-").toLowerCase();
  if (locale === "pt" || locale.startsWith("pt-")) return "pt-BR";
  if (locale === "zh" || locale.startsWith("zh-hans") || locale.startsWith("zh-cn") || locale.startsWith("zh-sg")) return "zh-CN";
  const primary = locale.split("-")[0];
  return SUPPORTED_LANGUAGES.includes(primary) ? primary : "en";
}

export function resolveLocale(choice, hostLocale) {
  return choice && choice !== "auto" && SUPPORTED_LANGUAGES.includes(choice)
    ? choice : normalizeLocale(hostLocale);
}

export function isRtl(locale) {
  return locale === "ar" || locale === "fa";
}

export function translate(locale, key, params = {}) {
  const language = normalizeLocale(locale);
  const text = MESSAGES[language]?.[key] ?? MESSAGES.en[key] ?? key;
  return text.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (_, token) =>
    Object.prototype.hasOwnProperty.call(params, token) ? String(params[token]) : "{" + token + "}");
}
