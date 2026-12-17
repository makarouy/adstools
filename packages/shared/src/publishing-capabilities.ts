/**
 * Publishing capability registry.
 *
 * This registry describes what the current SocialFlow adapters implement.
 * It is deliberately separate from provider marketing/API capability: a
 * platform may support a format officially while this application does not
 * implement it yet. Account permissions and provider review status are runtime
 * checks and must not be inferred from this static registry.
 */

export type PublishingPlatform = "FACEBOOK" | "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
export type PublishingFormat =
  | "text"
  | "photos"
  | "video"
  | "reel"
  | "story"
  | "media_carousel"
  | "link_carousel";

export type CapabilityStatus = "SUPPORTED" | "PARTIALLY_SUPPORTED" | "NOT_IMPLEMENTED";

export interface FormatCapability {
  status: CapabilityStatus;
  minMedia: number;
  maxMedia: number;
  mediaTypes: readonly ("image" | "video")[];
  /** Human-readable implementation note, not a guarantee of account eligibility. */
  note?: string;
}

export interface PlatformPublishingCapability {
  platform: PublishingPlatform;
  formats: Readonly<Partial<Record<PublishingFormat, FormatCapability>>>;
  scheduling: "NATIVE" | "WORKER_DELAYED" | "UNAVAILABLE";
}

const image = ["image"] as const;
const video = ["video"] as const;
const imageOrVideo = ["image", "video"] as const;

export const PUBLISHING_CAPABILITIES: Readonly<
  Record<PublishingPlatform, PlatformPublishingCapability>
> = {
  FACEBOOK: {
    platform: "FACEBOOK",
    scheduling: "NATIVE",
    formats: {
      text: { status: "SUPPORTED", minMedia: 0, maxMedia: 0, mediaTypes: [] },
      photos: { status: "SUPPORTED", minMedia: 1, maxMedia: 10, mediaTypes: image },
      video: { status: "SUPPORTED", minMedia: 1, maxMedia: 1, mediaTypes: video },
      reel: { status: "SUPPORTED", minMedia: 1, maxMedia: 1, mediaTypes: video },
      story: { status: "SUPPORTED", minMedia: 1, maxMedia: 1, mediaTypes: imageOrVideo },
      media_carousel: {
        status: "SUPPORTED",
        minMedia: 2,
        maxMedia: 10,
        mediaTypes: image,
        note: "Organic multi-photo post; video carousel is not supported by this adapter.",
      },
      link_carousel: {
        status: "SUPPORTED",
        minMedia: 0,
        maxMedia: 0,
        mediaTypes: [],
        note: "Link cards with externally hosted image URLs.",
      },
    },
  },
  INSTAGRAM: {
    platform: "INSTAGRAM",
    scheduling: "WORKER_DELAYED",
    formats: {
      photos: { status: "SUPPORTED", minMedia: 1, maxMedia: 10, mediaTypes: image, note: "Multiple images are published as an Instagram carousel by the adapter; use media_carousel for mixed image/video items." },
      video: { status: "SUPPORTED", minMedia: 1, maxMedia: 1, mediaTypes: video },
      reel: { status: "SUPPORTED", minMedia: 1, maxMedia: 1, mediaTypes: video },
      story: { status: "SUPPORTED", minMedia: 1, maxMedia: 1, mediaTypes: imageOrVideo },
      media_carousel: {
        status: "SUPPORTED",
        minMedia: 2,
        maxMedia: 10,
        mediaTypes: imageOrVideo,
        note: "Mixed image/video carousel; provider validation still applies.",
      },
    },
  },
  TIKTOK: {
    platform: "TIKTOK",
    scheduling: "WORKER_DELAYED",
    formats: {
      video: { status: "SUPPORTED", minMedia: 1, maxMedia: 1, mediaTypes: video },
      reel: {
        status: "PARTIALLY_SUPPORTED",
        minMedia: 1,
        maxMedia: 1,
        mediaTypes: video,
        note: "Mapped to TikTok video publishing; not a distinct TikTok Reel format.",
      },
    },
  },
  YOUTUBE: {
    platform: "YOUTUBE",
    scheduling: "NATIVE",
    formats: {
      video: { status: "SUPPORTED", minMedia: 1, maxMedia: 1, mediaTypes: video },
      reel: {
        status: "PARTIALLY_SUPPORTED",
        minMedia: 1,
        maxMedia: 1,
        mediaTypes: video,
        note: "Mapped to a standard YouTube video upload; Shorts classification is determined by YouTube.",
      },
    },
  },
};

export interface CapabilityValidation {
  ok: boolean;
  errors: string[];
}

/** Resolve legacy carousel payloads without changing their persisted shape. */
export function resolvePublishingFormat(input: {
  kind: "text" | "photos" | "video" | "reel" | "story" | "carousel";
  mediaCount?: number;
  cardCount?: number;
}): PublishingFormat {
  if (input.kind !== "carousel") return input.kind;
  return (input.mediaCount ?? 0) >= 2 ? "media_carousel" : "link_carousel";
}

export function validateFormatCapability(
  platform: PublishingPlatform,
  format: PublishingFormat,
  mediaTypes: readonly ("image" | "video")[],
): CapabilityValidation {
  const capability = PUBLISHING_CAPABILITIES[platform].formats[format];
  if (!capability || capability.status === "NOT_IMPLEMENTED") {
    return { ok: false, errors: [`${platform} does not have a ${format} publishing adapter implemented.`] };
  }

  const errors: string[] = [];
  if (mediaTypes.length < capability.minMedia) {
    errors.push(`${platform} ${format} requires at least ${capability.minMedia} media item(s).`);
  }
  if (mediaTypes.length > capability.maxMedia) {
    errors.push(`${platform} ${format} allows at most ${capability.maxMedia} media item(s).`);
  }
  for (const type of mediaTypes) {
    if (!capability.mediaTypes.includes(type)) {
      errors.push(`${platform} ${format} does not accept ${type} media.`);
      break;
    }
  }
  return { ok: errors.length === 0, errors };
}
