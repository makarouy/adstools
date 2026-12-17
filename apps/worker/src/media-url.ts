import { mediaPublicUrl } from "@socialflow/shared";

/**
 * URL for an object in storage, used by social providers to fetch media
 * cloud-to-cloud (public base URL, else a presigned GET). The rule lives in
 * @socialflow/shared so the API's storage check verifies exactly this URL.
 */
export function s3PublicUrl(objectKey: string): string {
  return mediaPublicUrl(objectKey);
}
