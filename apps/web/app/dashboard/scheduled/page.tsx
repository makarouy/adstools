"use client";

import { Shell } from "../shell";
import { PostsList } from "../posts-list";

export default function ScheduledPage() {
  return <Shell active="scheduled"><PostsList scheduledOnly /></Shell>;
}
