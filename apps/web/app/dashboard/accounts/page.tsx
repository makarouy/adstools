"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, auth, ApiError } from "../../lib/api";
import { Shell } from "../shell";

type Account = Awaited<ReturnType<typeof api.listAccounts>>[number];

export default function AccountsPage() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!auth.access || !auth.workspace) {
      router.push("/login");
      return;
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("connected")) setNotice("Account connected.");
    if (params.get("error")) setError(params.get("error"));
    api
      .listAccounts(auth.workspace)
      .then(setAccounts)
      .catch((e) => setError(e instanceof ApiError ? e.message : "Failed to load accounts"));
  }, [router]);

  async function connect() {
    setError(null);
    try {
      const { authorizeUrl } = await api.connectFacebook(auth.workspace!);
      window.location.href = authorizeUrl;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start connection");
    }
  }

  async function connectYouTube() {
    setError(null);
    try {
      const { authorizeUrl } = await api.connectYouTube(auth.workspace!);
      window.location.href = authorizeUrl;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start connection");
    }
  }

  async function connectTikTok() {
    setError(null);
    try {
      const { authorizeUrl } = await api.connectTikTok(auth.workspace!);
      window.location.href = authorizeUrl;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not start connection");
    }
  }

  async function disconnect(accountId: string, displayName: string) {
    if (!confirm(`Disconnect ${displayName}? Existing posts and history will be kept, but publishing to this account will stop.`)) return;
    setError(null);
    try {
      await api.disconnectAccount(auth.workspace!, accountId);
      setAccounts((current) => current?.map((a) => a.id === accountId
        ? { ...a, status: "REVOKED" }
        : a) ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not disconnect account");
    }
  }

  function reconnect(provider: string) {
    if (provider === "FACEBOOK" || provider === "INSTAGRAM") return connect();
    if (provider === "YOUTUBE") return connectYouTube();
    if (provider === "TIKTOK") return connectTikTok();
  }

  return (
    <Shell active="accounts">
      <header>
        <div>
          <span className="eyebrow">WORKSPACE</span>
          <h1>Social accounts</h1>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={connect}>Connect Facebook</button>
          <button onClick={connectYouTube}>Connect YouTube</button>
          <button onClick={connectTikTok}>Connect TikTok</button>
        </div>
      </header>
      {notice && <p style={{ color: "#7ee0a8" }}>{notice}</p>}
      {error && <p style={{ color: "#ff8097" }}>{error}</p>}
      {!accounts ? (
        <p style={{ color: "#9cabc7" }}>Loading…</p>
      ) : accounts.length === 0 ? (
        <article className="empty">
          <h2>No accounts connected</h2>
          <p>Connect a Facebook account to pick the Pages you manage, then publish to them.</p>
          <button onClick={connect}>Connect Facebook</button>
        </article>
      ) : (
        <div style={{ display: "grid", gap: 14 }}>
          {accounts.map((a) => (
            <article key={a.id} className="empty" style={{ marginTop: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <div>
                  <strong style={{ fontSize: 18 }}>{a.displayName}</strong>{" "}
                  <span style={{ color: "#9cabc7" }}>· {a.provider.toLowerCase()} · {a.status.toLowerCase()}</span>
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {a.status === "ACTIVE" ? (
                    <button className="ghost" style={{ width: "auto" }} onClick={() => void disconnect(a.id, a.displayName)}>Disconnect</button>
                  ) : (
                    <button style={{ width: "auto" }} onClick={() => void reconnect(a.provider)}>Reconnect</button>
                  )}
                </div>
              </div>
              <ul style={{ color: "#aab7d2", marginTop: 10 }}>
                {a.profiles.map((p) => (
                  <li key={p.id}>{p.name}</li>
                ))}
              </ul>
              {a.status !== "ACTIVE" && <p className="mini" style={{ color: "#ffcf6b" }}>This connection is inactive. Reconnect to restore publishing access. Existing post history is retained.</p>}
            </article>
          ))}
        </div>
      )}
    </Shell>
  );
}

