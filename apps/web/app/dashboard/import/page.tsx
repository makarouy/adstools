"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { auth } from "../../lib/api";
import { Shell } from "../shell";
import { AddMedia, mediaBusy, readyIds, type MediaItem } from "../add-media";

/**
 * Smart URL import: paste links → each is detected and previewed → imported and
 * processed into the media library → "Create post" opens the composer with the
 * ready media already attached, in this order.
 */
export default function ImportPage() {
  const router = useRouter();
  const [items, setItems] = useState<MediaItem[]>([]);

  useEffect(() => {
    if (!auth.access || !auth.workspace) router.push("/login");
  }, [router]);

  const ready = readyIds(items);
  const waiting = items.filter((i) => ["original_required", "permission_required", "connected_account_required", "public_content_access_required"].includes(i.status)).length;

  return (
    <Shell active="import">
      <h1 style={{ marginBottom: 4 }}>Import from links</h1>
      <p className="muted" style={{ marginTop: 0 }}>
        Paste up to 20 links. Each one is checked, previewed and imported into your media library — then start a post with them.
      </p>
      <AddMedia items={items} setItems={setItems} accept="both" max={20} initialTab="urls" allowClearCompleted />
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", marginTop: 16 }}>
        <button
          type="button"
          style={{ width: "auto" }}
          disabled={!ready.length}
          onClick={() => router.push(`/dashboard/create?media=${ready.join(",")}`)}
        >
          Create post with {ready.length || "the"} {ready.length === 1 ? "file" : "files"}
        </button>
        <span className="mini">
          {mediaBusy(items) ? "Still importing — you can start the post now with what's ready, or wait." : ""}
          {waiting ? ` ${waiting} link${waiting > 1 ? "s" : ""} need${waiting > 1 ? "" : "s"} the original file or a connected account.` : ""}
          {" "}Everything imported is also in the Media library.
        </span>
      </div>
    </Shell>
  );
}
