import { requireVedAccess, VedAccessError } from "@/lib/ved-calculation/server-access";
import { DIRECT_UPLOAD, fileError, validName, type Item } from "@/lib/ved-documents/model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const bucket = "ved-documents";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[47][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const fail = (error: string, status = 400) => Response.json({ error }, { status, headers });
const notFound = () => fail("Документ недоступен. Обновите список.", 404);
function databaseError(err: { message: string; code: string }) {
  if (err.message.includes("ved_drive_purge_trashed_file"))
    return fail("Удаление уже началось. Обновите список.", 409);
  if (err.code === "23505") return fail("Такое имя уже есть в папке. Выберите другое название.", 409);
  if (err.message.includes("folder_cycle"))
    return fail("Папку нельзя переместить в саму себя или её подпапку.");
  if (err.message.includes("extension_changed")) return fail("Расширение файла менять нельзя.");
  if (err.message.includes("stale_item"))
    return fail("Другой сотрудник изменил документ. Обновите список.", 409);
  if (err.message.includes("missing_")) return notFound();
  console.error("VED drive database", err.code);
  return fail("Хранилище документов недоступно. Повторите позже.", 503);
}
function handle(error: unknown) {
  if (error instanceof VedAccessError)
    return fail(error.status === 401 ? "Войдите в ПАНДУ." : "Нет доступа к документам ВЭД.", error.status);
  return fail("Не удалось связаться с хранилищем. Обновите список.", 503);
}
// The drive schema only has a mutable version timestamp. UUIDv7 keeps creation
// time in the first 48 bits, including for folders without a storage object.
function newDriveId() {
  const time = Date.now().toString(16).padStart(12, "0");
  return time.slice(0, 8) + "-" + time.slice(8) + "-7" + crypto.randomUUID().slice(15);
}

type DriveAdmin = Awaited<ReturnType<typeof requireVedAccess>>["admin"];
async function withAddedDates(admin: DriveAdmin, items: Omit<Item, "added">[]) {
  const missing = new Set(items.filter((t) => t.size !== null && t.id[14] === "4").map((t) => t.id));
  const dates = new Map<string, string>();
  // Legacy files keep their object name across moves and renames. Only return
  // dates for IDs already authorized by ved_drive_list.
  if (missing.size) {
    try {
      const storage = admin.storage.from(bucket);
      const limit = 500;
      for (let offset = 0; missing.size; offset += limit) {
        const { data, error } = await storage.list("", {
          offset, limit, sortBy: { column: "name", order: "asc" },
        });
        if (error) throw error;
        for (const object of data) {
          if (missing.delete(object.name) && object.created_at && Number.isFinite(Date.parse(object.created_at))) {
            dates.set(object.name, object.created_at);
          }
        }
        if (data.length < limit) break;
      }
    } catch {
      console.warn("VED documents: some legacy upload dates are unavailable");
    }
  }
  return items.map((t) => ({
    ...t,
    added: t.id[14] === "7"
      ? new Date(parseInt(t.id.slice(0, 13).replace("-", ""), 16)).toISOString()
      : dates.get(t.id) ?? null,
  }));
}

export async function GET(request: Request) {
  try {
    const { admin, user, canEdit } = await requireVedAccess(false,"documents");
    const id = new URL(request.url).searchParams.get("id");
    if (id === null) {
      const { data, error } = await admin.rpc("ved_drive_list", { p_user: user.id, p_edit: canEdit });
      if (error) return databaseError(error);
      return Response.json({ items: await withAddedDates(admin, data), canEdit }, { headers });
    }
    if (!uuid.test(id)) return notFound();
    const active = await admin.rpc("ved_drive_active", { p_id: id });
    if (active.error) return databaseError(active.error);
    if (!active.data) return notFound();
    const { data: item, error } = await admin
      .from("ved_drive_nodes")
      .select("name,bytes")
      .eq("id", id)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) return databaseError(error);
    if (!item?.bytes) return notFound();
    const file = await admin.storage.from(bucket).download(id);
    if (file.error || file.data.size !== item.bytes)
      return fail("Не удалось получить оригинал целиком.", 502);
    return new Response(file.data, {
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(item.bytes),
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition":
          "attachment; filename*=UTF-8''" +
          encodeURIComponent(item.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16)),
      },
    });
  } catch (e) {
    return handle(e);
  }
}

// Bound both chunked uploads and JSON before allocating a contiguous buffer.
async function body(req: Request, limit: number) {
  if (Number(req.headers.get("content-length")) > limit || !req.body) return null;
  const reader = req.body.getReader(),
    parts: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts, size);
}

export async function POST(req: Request) {
  try {
    if (req.headers.get("x-panda-drive") !== "1" || req.headers.get("sec-fetch-site") === "cross-site")
      return fail("Запрос отклонён.", 403);
    const type = req.headers.get("content-type")?.split(";")[0];
    const upload = type === "application/octet-stream";
    if (!upload && type !== "application/json") return fail("Неверный тип запроса.", 415);
    const session = await requireVedAccess(upload,"documents");
    const { admin, user } = session;
    const bytes = await body(req, upload ? DIRECT_UPLOAD : 4096);
    if (!bytes) return fail("Превышен допустимый размер запроса.", 413);
    let data;
    try {
      data = upload
        ? {
            op: "upload",
            parent: req.headers.get("x-folder") || null,
            name: decodeURIComponent(req.headers.get("x-file-name") || ""),
          }
        : JSON.parse(bytes.toString("utf8"));
    } catch {
      return fail("Неверное имя или параметры запроса.");
    }
    const op = data?.op;
    if (!upload && (op==="beginUpload" || op==="finishUpload")) {
      if (!session.canEdit) return fail("Изменения доступны только сотрудникам ВЭД.",403);
      if (op==="finishUpload") {
        if(typeof data.id!=="string"||!uuid.test(data.id))return notFound();
        const completed=await admin.rpc("ved_finish_upload",{p_user:user.id,p_id:data.id});
        if(completed.error)return databaseError(completed.error);
        return Response.json({id:data.id},{headers});
      }
      const filename=typeof data.name==="string" ? data.name.normalize("NFC").trim() : "";
      if(!validName(filename)||!Number.isSafeInteger(data.size)||data.size<=DIRECT_UPLOAD||
         (data.parent!==null && (typeof data.parent!=="string"||!uuid.test(data.parent))))return fail("Проверьте параметры файла.");
      const problem=fileError(filename,data.size);
      if(problem)return fail(problem);
      const key=newDriveId();
      const signed=await admin.storage.from(bucket).createSignedUploadUrl(key,{upsert:false});
      if(signed.error)return fail("Не удалось начать загрузку.",502);
      const saved=await admin.from("ved_upload_sessions").insert({id:key,actor:user.id,folder:data.parent,name:filename,bytes:data.size});
      if(saved.error)return databaseError(saved.error);
      return Response.json({id:key,token:signed.data.token},{headers});
    }
    if (!upload && !["folder", "rename", "move", "trash", "restore", "star", "unstar", "purge"].includes(op))
      return fail("Неизвестное действие.");
    if (!session.canEdit && op !== "star" && op !== "unstar")
      return fail("Изменения доступны только сотрудникам ВЭД.", 403);
    const creating = upload || op === "folder";
    const id = creating ? newDriveId() : data.id;
    const parent = data.parent ?? null;
    if (
      typeof id !== "string" ||
      !uuid.test(id) ||
      (parent !== null && (typeof parent !== "string" || !uuid.test(parent)))
    )
      return fail("Неверный адрес.");
    if (op === "move" && !Object.hasOwn(data, "parent")) return fail("Выберите папку назначения.");
    if (op === "purge") {
      if (typeof data.version !== "string" || !data.version) return fail("Обновите список перед удалением.");
      const args = { p_id: id.toLowerCase(), p_version: data.version };
      const start = await admin.rpc("ved_drive_purge", { ...args, p_finish: false });
      if (start.error) return databaseError(start.error);
      const pending = () => fail("Удаление не подтверждено. Обновите корзину и повторите удаление.", 502);
      const removed = await admin.storage.from(bucket).remove([args.p_id]);
      if (removed.error) return pending();
      const finish = await admin.rpc("ved_drive_purge", { ...args, p_finish: true });
      if (finish.error) return pending();
      return Response.json({ id }, { headers });
    }
    const name = typeof data.name === "string" ? data.name.normalize("NFC").trim() : "";
    if ((creating || op === "rename") && !validName(name))
      return fail("Укажите корректное название до 220 знаков.");
    if (upload) {
      if (req.headers.get("x-file-size") !== String(bytes.length)) {
        return fail("Файл получен не полностью. Повторите загрузку.");
      }
      const problem = fileError(name, bytes.length);
      if (problem) return fail(problem);
      const result = await admin.storage
        .from(bucket)
        .upload(id, bytes, { contentType: "application/octet-stream", upsert: false });
      if (result.error) return fail("Файл не загружен. Проверьте соединение и размер файла.", 502);
    }
    const result = await admin.rpc("ved_drive_change", {
      p_user: user.id,
      p_op: op,
      p_id: id,
      p_parent: parent,
      p_name: name || null,
      p_bytes: upload ? bytes.length : null,
      p_version: !creating && typeof data.version === "string" ? data.version : null,
    });
    if (result.error) {
      // A lost response is ambiguous. Never remove an object after a possible commit.
      if (upload && ["23505", "23514", "P0001", "23503"].includes(result.error.code)) {
        const cleanup = await admin.storage.from(bucket).remove([id]);
        if (cleanup.error) console.error("VED drive unlinked upload", id);
      }
      return databaseError(result.error);
    }
    return Response.json({ id }, { headers });
  } catch (e) {
    return handle(e);
  }
}
