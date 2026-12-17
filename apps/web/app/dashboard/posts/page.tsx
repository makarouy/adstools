"use client";

import { Shell } from "../shell";
import { PostsList } from "../posts-list";

export default function PostsPage() {
  return <Shell active="posts"><PostsList /></Shell>;
}
