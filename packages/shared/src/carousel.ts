/**
 * Carousel capabilities per platform and validation.
 *
 * These rules encode each platform's real, documented organic-API limits for
 * multi-item posts, so the editor can validate before anything is queued and
 * we never fake a publish the platform wouldn't accept:
 *
 * - Facebook (Page feed): multi-photo post, images only. Mixed/video carousels
 *   are an Ads creative format, not organic, so video is not allowed here.
 * - Instagram: true carousel container, up to 10 items, images AND videos mixed.
 * - TikTok: photo carousel (images only); video is a single post, not a carousel.
 * - YouTube: no carousel concept.
 * - X (Twitter): up to 4 images in one post; video is single, not mixed.
 */

export type MediaType = "image" | "video";
export type CarouselPlatform = "facebook" | "instagram" | "tiktok" | "youtube" | "x";

export interface CarouselCapability {
  min: number;
  max: number;
  image: boolean;
  video: boolean;
  mixed: boolean;
  /** Human note shown in the editor. */
  note: string;
}

export const PLATFORM_CAROUSEL: Record<CarouselPlatform, CarouselCapability> = {
  facebook: { min: 2, max: 10, image: true, video: false, mixed: false, note: "Up to 10 photos. Video carousels are ads-only, not organic." },
  instagram: { min: 2, max: 10, image: true, video: true, mixed: true, note: "2–10 items, photos and videos can be mixed." },
  tiktok: { min: 2, max: 35, image: true, video: false, mixed: false, note: "Photo carousel only (2–35 images). Video is a single post." },
  youtube: { min: 0, max: 0, image: false, video: false, mixed: false, note: "YouTube has no carousel format." },
  x: { min: 2, max: 4, image: true, video: false, mixed: false, note: "Up to 4 images per post." },
};

const LABEL: Record<CarouselPlatform, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  x: "X",
};

export interface CarouselValidation {
  ok: boolean;
  errors: string[];
}

/** Validate a set of ordered slide media types against a platform's limits. */
export function validateCarousel(
  platform: CarouselPlatform,
  items: { type: MediaType }[],
): CarouselValidation {
  const cap = PLATFORM_CAROUSEL[platform];
  const name = LABEL[platform];
  const errors: string[] = [];
  if (cap.max === 0) {
    return { ok: false, errors: [`${name} does not support carousels.`] };
  }
  if (items.length < cap.min) errors.push(`${name} needs at least ${cap.min} slides.`);
  if (items.length > cap.max) errors.push(`${name} allows at most ${cap.max} slides.`);
  const hasImage = items.some((i) => i.type === "image");
  const hasVideo = items.some((i) => i.type === "video");
  if (hasVideo && !cap.video) {
    errors.push(
      platform === "facebook"
        ? "Facebook has no organic video carousel (video carousels are an ads-only format). Post each video as its own video post instead."
        : `${name} carousels support images only.`,
    );
  }
  if (hasImage && hasVideo && !cap.mixed) {
    errors.push(`${name} does not allow mixing images and videos in one carousel.`);
  }
  return { ok: errors.length === 0, errors };
}

/** Validate across several target platforms at once. */
export function validateCarouselForPlatforms(
  platforms: CarouselPlatform[],
  items: { type: MediaType }[],
): Record<string, CarouselValidation> {
  const out: Record<string, CarouselValidation> = {};
  for (const p of platforms) out[p] = validateCarousel(p, items);
  return out;
}
