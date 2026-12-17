export const PUBLISHING_QUEUE = "publishing";
export const MEDIA_IMPORT_QUEUE = "media-import";

export interface PublishJobData {
  publishJobId: string;
}
export interface ImportJobData {
  mediaAssetId: string;
}
