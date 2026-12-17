"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, auth, ApiError } from "../lib/api";

function AcceptInvite() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [status, setStatus] = useState<"working" | "done" | "error">("working");
  const [message, setMessage] = useState("Accepting your invitation…");

  useEffect(() => {
    if (!token) { setStatus("error"); setMessage("This invite link is missing its token."); return; }
    if (!auth.access) {
      // Keep the token so the user can come back after logging in.
      sessionStorage.setItem("sf_pending_invite", token);
      router.push("/login");
      return;
    }
    api.acceptInvite(token)
      .then((r) => {
        auth.workspace = r.workspaceId;
        setStatus("done");
        setMessage("You've joined the workspace. Redirecting…");
        setTimeout(() => router.push("/dashboard"), 1200);
      })
      .catch((e) => {
        setStatus("error");
        setMessage(e instanceof ApiError ? e.message : "Could not accept this invitation.");
      });
  }, [router, token]);

  return (
    <main style={{ maxWidth: 420, margin: "80px auto", padding: 24, textAlign: "center" }}>
      <h1>Workspace invitation</h1>
      <p className={status === "error" ? "err" : "muted"}>{message}</p>
      {status === "error" && <a href="/dashboard">Go to dashboard</a>}
    </main>
  );
}

export default function InvitePage() {
  return (
    <Suspense fallback={<main style={{ margin: "80px auto", textAlign: "center" }}>Loading…</main>}>
      <AcceptInvite />
    </Suspense>
  );
}
