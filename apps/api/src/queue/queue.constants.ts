export const PUBLISHING_QUEUE = "publishing";
export const MEDIA_IMPORT_QUEUE = "media-import";
export const ADS_QUEUE = "ads";
/** Redis key the worker refreshes every 30 s (expires after 90 s). Keep in sync with apps/worker/src/main.ts. */
export const WORKER_HEARTBEAT_KEY = "adstools:worker:heartbeat";

export interface PublishJobData {
  publishJobId: string;
}
export interface ImportJobData {
  mediaAssetId: string;
}
