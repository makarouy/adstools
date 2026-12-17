"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, auth, ApiError } from "../lib/api";

function Verify() {
  const token = useSearchParams().get("token") ?? "";
  const [state, setState] = useState<"working" | "done" | "error">("working");
  const [message, setMessage] = useState("Confirming your email address…");

  useEffect(() => {
    if (!token) {
      setState("error");
      setMessage("This link is missing its token. Open the link from the email again.");
      return;
    }
    api
      .verifyEmail(token)
      .then(() => {
        setState("done");
        setMessage("Your email address is confirmed.");
      })
      .catch((e) => {
        setState("error");
        setMessage(
          e instanceof ApiError
            ? `${e.message}. The link may have expired — sign in and send a new one from Account & security.`
            : "Couldn't confirm your email address.",
        );
      });
  }, [token]);

  return (
    <main className="shell">
      <div className="brand">adstools</div>
      <section style={{ maxWidth: 440, margin: "10vh auto" }}>
        <h1 style={{ fontSize: 30, letterSpacing: "-.03em", margin: "0 0 16px" }}>Email confirmation</h1>
        <p style={{ color: state === "error" ? "var(--danger)" : "var(--ink-2)" }}>{message}</p>
        {state !== "working" && (
          <p style={{ marginTop: 20 }}>
            <a href={auth.access ? "/dashboard" : "/login"} style={{ color: "var(--accent-ink)" }}>
              {auth.access ? "Go to dashboard" : "Sign in"}
            </a>
          </p>
        )}
      </section>
    </main>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={null}>
      <Verify />
    </Suspense>
  );
}
