// SPDX-FileCopyrightText: 2026 OpenTrix ESM contributors
// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, discoverApps, HR_APP, hrApi, IT_APP } from "../api/client";
import type { EntityInfo, PlatformRecord } from "../api/types";
import { hasPersonalList, useSession, type Module } from "../auth/AuthContext";
import { Alert, Button, EmptyState, PageHeader, Spinner, StatusBadge, TableWrap } from "../components/ui";
import { messageFor } from "../domain/errors";
import { formatDateTime, shortId } from "../domain/format";
import { accessChanged } from "../domain/recordAccess";
import { vi } from "../i18n/vi";

const LIMIT = 20;
const SOURCES = {
  it: { app: IT_APP, api, entity: "ticket", mine: "/my-requests", detail: "/tickets", label: vi.portal.itMine },
  hr: { app: HR_APP, api: hrApi, entity: "leaveRequest", mine: "/hr/my-requests", detail: "/hr/requests", label: vi.portal.hrMine },
} as const;

interface Row extends Pick<PlatformRecord<unknown>, "id" | "createdAt" | "state"> {
  module: Module;
  label: string;
}
type SourceResult =
  | { status: "loading" | "link" | "denied" | "changed" }
  | { status: "ready"; rows: Row[] }
  | { status: "error"; error: unknown };

async function personalMetadata(module: Module): Promise<EntityInfo | undefined> {
  const source = SOURCES[module];
  const visible = await discoverApps();
  if (!visible.some((app) => app.id === source.app)) return;
  return source.api.entity(source.entity);
}

async function readSource(module: Module, owner: string, active: () => boolean): Promise<SourceResult> {
  const source = SOURCES[module];
  const before = await personalMetadata(module);
  if (!active()) return { status: "loading" };
  if (!hasPersonalList(before?.allowedOperations)) return { status: "denied" };
  if (before?.allowedOperations.read === "all") return { status: "link" };

  const page = await source.api.list<unknown>(source.entity, { limit: LIMIT, offset: 0 });
  if (!active()) return { status: "loading" };
  const otherOwner = page.items.some((record) => record.createdBy !== owner);
  const after = await personalMetadata(module);
  if (!hasPersonalList(after?.allowedOperations)) return { status: "denied" };
  if (after?.allowedOperations.read === "all") return { status: "link" };
  if (otherOwner) return { status: "changed" };
  return {
    status: "ready",
    rows: page.items.map(({ id, createdAt, state }) => ({
      id, createdAt, state, module,
      label: after?.workflow?.states.find((item) => item.id === state)?.name.vi ?? state ?? vi.common.none,
    })),
  };
}

function usePersonalSource(module: Module, userId: string, enabled: boolean) {
  const [result, setResult] = useState<SourceResult>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void readSource(module, userId, () => !cancelled).then(
      (value) => { if (!cancelled) setResult(value); },
      (error: unknown) => { if (!cancelled) setResult(accessChanged(error) ? { status: "denied" } : { status: "error", error }); },
    );
    return () => { cancelled = true; };
  }, [module, userId, enabled, attempt]);
  return {
    result,
    retry: () => {
      setResult({ status: "loading" });
      setAttempt((value) => value + 1);
    },
  };
}

// Core emits UTC ISO instants, with optional fractional seconds.
const sortTime = (value: string) => value.replace(/(?:\.(\d+))?Z$/, (_, digits?: string) => `.${(digits ?? "").padEnd(9, "0")}Z`);
const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

export function MyRequests() {
  const { apps, user, moduleErrors, refreshAccess } = useSession();
  const it = usePersonalSource("it", user.id, hasPersonalList(apps.it?.ticket.allowedOperations));
  const hr = usePersonalSource("hr", user.id, hasPersonalList(apps.hr?.leave.allowedOperations));
  const sources = [
    { module: "it", active: hasPersonalList(apps.it?.ticket.allowedOperations), ...it },
    { module: "hr", active: hasPersonalList(apps.hr?.leave.allowedOperations), ...hr },
  ] as const;
  const rows = sources.flatMap(({ active, result }) => active && result.status === "ready" ? result.rows : [])
    .sort((a, b) => compare(sortTime(b.createdAt), sortTime(a.createdAt)) || compare(a.id, b.id)
      || compare(SOURCES[a.module].app, SOURCES[b.module].app))
    .slice(0, LIMIT);
  const verified = sources.some(({ active, result }) => active && result.status === "ready");
  const incomplete = sources.some(({ module, active, result }) => moduleErrors?.[module] || (active && result.status !== "ready" && result.status !== "link"));

  return (
    <>
      <PageHeader title={vi.nav.myRequests} />
      <div className="portal-links">
        {sources.map(({ module, active, result, retry }) => {
          const name = vi.portal[module];
          const error = moduleErrors?.[module];
          if (error) return <Alert key={module} tone="error" title={name} actions={
            <Button onClick={() => void refreshAccess(module)}>{vi.common.retry}</Button>
          }>{messageFor(error)}</Alert>;
          if (!active) return null;
          if (result.status === "loading") return <Spinner key={module} label={name} />;
          if (result.status === "error" || result.status === "changed" || result.status === "denied") {
            return <Alert key={module} tone="warning" title={name} actions={<Button onClick={retry}>{vi.common.retry}</Button>}>
              {result.status === "error" ? messageFor(result.error) : result.status === "denied" ? vi.errors.forbidden : vi.portal.permissionChanged}
            </Alert>;
          }
          return <Link className="btn" key={module} to={SOURCES[module].mine}>{SOURCES[module].label}</Link>;
        })}
      </div>
      {verified && <section className="card" aria-labelledby="recent-heading">
        <h2 id="recent-heading">{vi.portal.recent}</h2>
        <p className="muted">{vi.portal.recentHint}</p>
        {rows.length ? (
          <TableWrap label={vi.portal.recent}>
            <table className="table responsive">
              <thead><tr>{[vi.portal.service, vi.portal.code, vi.ticket.state, vi.portal.created].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
              <tbody>{rows.map((row) => <tr key={`${row.module}/${row.id}`}>
                <td data-label={vi.portal.service}>{vi.portal[row.module]}</td>
                <td data-label={vi.portal.code}><Link to={`${SOURCES[row.module].detail}/${row.id}`} state={{ personal: "/requests" }}>{shortId(row.id)}</Link></td>
                <td data-label={vi.ticket.state}><StatusBadge state={row.state} label={row.label} /></td>
                <td data-label={vi.portal.created}>{formatDateTime(row.createdAt)}</td>
              </tr>)}</tbody>
            </table>
          </TableWrap>
        ) : !incomplete ? <EmptyState title={vi.portal.noRecent} /> : null}
      </section>}
    </>
  );
}
