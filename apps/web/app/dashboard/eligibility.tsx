"use client";

import type { Eligibility } from "../lib/api";

const MARK: Record<string, { icon: string; color: string; word: string }> = {
  pass: { icon: "✓", color: "var(--success)", word: "OK" },
  warn: { icon: "!", color: "var(--warn)", word: "Warning" },
  fail: { icon: "✕", color: "var(--danger)", word: "Blocks publishing" },
  unknown: { icon: "?", color: "var(--muted)", word: "Not confirmed" },
};

/** Verdict line for a profile: can it publish, can't it, or unconfirmed. */
export function EligibilityBadge({ canPublish }: { canPublish: boolean | null }) {
  const [text, color] =
    canPublish === true ? ["Can publish", "var(--success)"] : canPublish === false ? ["Can't publish", "var(--danger)"] : ["Not confirmed", "var(--warn)"];
  return <span data-status="eligibility" style={{ color, fontWeight: 700 }}>{text}</span>;
}

/** Every check with its reason and, when something is wrong, what to do. */
export function EligibilityChecks({ e }: { e: Eligibility }) {
  return (
    <ul data-status="eligibility-checks" style={{ listStyle: "none", padding: 0, margin: "6px 0 0", display: "grid", gap: 6 }}>
      {e.checks.map((c) => {
        // Informational checks never block, so an unconfirmed one shouldn't read as a blocker.
        const m = c.blocking === false && c.status === "unknown" ? { ...MARK.unknown!, word: "Information" } : MARK[c.status]!;
        return (
          <li key={c.id} className="mini" style={{ display: "grid", gridTemplateColumns: "18px 1fr", gap: 6 }}>
            <span aria-label={m.word} title={m.word} style={{ color: m.color, fontWeight: 700 }}>{m.icon}</span>
            <span>
              <strong>{c.label}</strong> — {c.detail}
              {c.fix && c.status !== "pass" && <><br /><span style={{ color: "var(--ink-2)" }}>What to do: {c.fix}</span></>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
