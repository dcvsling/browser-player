export const CLOUD_THUMBNAIL_UNAVAILABLE = "OneDrive 無法提供此影片的縮圖；已使用預設圖，不影響播放。";

export class CloudThumbnailUnavailableError extends Error {
  constructor() {
    super(CLOUD_THUMBNAIL_UNAVAILABLE);
    this.name = "CloudThumbnailUnavailableError";
  }
}

export function hasThumbnailProcessingFailure(value: unknown): boolean {
  return typeof value === "string" && /VideoThumbnailProcessingFailure/i.test(value);
}

export async function isOneDriveThumbnail406(response: Response): Promise<boolean> {
  if (response.status !== 406) return false;
  try {
    // Keep the original body available to the caller for other errors.
    return hasThumbnailProcessingFailure(await response.clone().text());
  } catch {
    return false;
  }
}

export async function downloadCloudThumbnail(url: string): Promise<Blob> {
  if (!url) throw new CloudThumbnailUnavailableError();
  const response = await fetch(url);
  if (await isOneDriveThumbnail406(response)) throw new CloudThumbnailUnavailableError();
  if (!response.ok) throw new Error(`下載縮圖失敗：${response.status}`);
  const blob = await response.blob();
  if (!blob.size || (blob.type && !blob.type.startsWith("image/") && blob.type !== "application/octet-stream")) {
    throw new Error("OneDrive 未回傳有效的縮圖影像。");
  }
  return blob;
}

export function cloudThumbnailAutoRetry(
  job: { status: string; thumbnailRevision?: string | null },
  revision: string
): "retry" | "bind-revision" | "keep" {
  if (job.status === "failed") return "retry";
  if (job.status !== "unavailable") return "keep";
  if (job.thumbnailRevision == null) return "bind-revision";
  return revision && revision !== job.thumbnailRevision ? "retry" : "keep";
}
