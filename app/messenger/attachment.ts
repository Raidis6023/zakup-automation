import type { createClient } from "@/lib/supabase/client";

export type DraftAttachment = { file: File; asDocument: boolean };

export function attachmentKind(name: string) {
  if (/\.(?:avif|gif|jpe?g|png|webp)$/i.test(name)) return "photo";
  if (/\.(?:mp4|webm|mov|m4v|ogv)$/i.test(name)) return "video";
  return "file";
}

export const bucket = "workspace-messenger";
export const attachmentLimit = 200 * 1024 * 1024;
const chunkSize = 6 * 1024 * 1024;
type Client = ReturnType<typeof createClient>;

export async function uploadAttachment(client: Client, path: string, file: File, progress: (value: number) => void) {
  if (file.size <= chunkSize) {
    const { error } = await client.storage.from(bucket).upload(path, await file.arrayBuffer(), {
      contentType: "application/octet-stream", cacheControl: "0",
    });
    if (error && !("status" in error && error.status === 409)
      && !("statusCode" in error && error.statusCode === "409")) throw error;
    progress(100);
    return;
  }

  const { data, error } = await client.auth.getSession();
  if (error || !data.session) throw new Error("Сессия истекла");
  const { Upload } = await import("tus-js-client");
  const endpoint = new URL("/storage/v1/upload/resumable", process.env.NEXT_PUBLIC_SUPABASE_URL).href;
  await new Promise<void>((resolve, reject) => {
    const upload = new Upload(file, {
      endpoint,
      chunkSize,
      retryDelays: [0, 1000, 3000, 5000],
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      fingerprint: async () => endpoint + "/" + bucket + "/" + path,
      headers: { authorization: "Bearer " + data.session.access_token },
      metadata: { bucketName: bucket, objectName: path, contentType: "application/octet-stream", cacheControl: "0" },
      onProgress: (sent, total) => progress(Math.round(100 * sent / total)),
      onSuccess: () => resolve(),
      onError: error => {
        if (!("originalResponse" in error) || error.originalResponse?.getStatus() !== 409) { reject(error); return; }
        void client.storage.from(bucket).exists(path).then(result => {
          if (!result.error && result.data) { progress(100); resolve(); }
          else reject(error);
        }, reject);
      },
    });
    void upload.findPreviousUploads().then(previous => {
      if (previous.length) upload.resumeFromPreviousUpload(previous[0]);
      upload.start();
    }, reject);
  });
}
