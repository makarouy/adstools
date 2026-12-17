"use client";

/**
 * Admin-dashboard building blocks shared by every page: a page header with
 * description and actions, a strip of stat cards, and panels with a title bar
 * (count, tools) around tables, lists and forms.
 */
import type { ReactNode } from "react";

export function PageHeader(props: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div className="ph-text">
        <h1>{props.title}</h1>
        {props.description && <p>{props.description}</p>}
      </div>
      {props.actions && <div className="ph-actions">{props.actions}</div>}
    </div>
  );
}

export function StatStrip(props: { items: { label: string; value: ReactNode; tone?: "success" | "warn" | "danger" | "info" }[] }) {
  return (
    <div className="stat-strip">
      {props.items.map((s) => (
        <div key={s.label} className={`stat-tile ${s.tone ?? ""}`}>
          <span>{s.label}</span>
          <strong>{s.value}</strong>
        </div>
      ))}
    </div>
  );
}

export function Panel(props: { title: ReactNode; count?: number; tools?: ReactNode; children: ReactNode; flush?: boolean; className?: string }) {
  return (
    <section className={`panel admin-panel ${props.className ?? ""}`}>
      <div className="panel-head">
        <h2>{props.title}{props.count !== undefined && <span className="count">{props.count}</span>}</h2>
        {props.tools && <div className="panel-tools">{props.tools}</div>}
      </div>
      <div className={props.flush ? "" : "panel-body"}>{props.children}</div>
    </section>
  );
}

export function EmptyState(props: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <strong>{props.title}</strong>
      {props.children && <p>{props.children}</p>}
      {props.action}
    </div>
  );
}
