// SPDX-FileCopyrightText: 2026 OpenTrix ESM contributors
// SPDX-License-Identifier: Apache-2.0
import { useEffect, type ReactNode } from "react";
import { Link, Outlet, Route, Routes } from "react-router-dom";
import type { EntityInfo } from "./api/types";
import { hasPersonalList, useAuth, useReady, useSession } from "./auth/AuthContext";
import { Layout } from "./components/Layout";
import { Logo } from "./components/Logo";
import { Alert, Button, EmptyState, Spinner } from "./components/ui";
import { messageFor } from "./domain/errors";
import { vi } from "./i18n/vi";
import { Audit } from "./pages/Audit";
import { Categories } from "./pages/Categories";
import { Dashboard } from "./pages/Dashboard";
import { LeaveAudit } from "./pages/LeaveAudit";
import { LeaveDashboard } from "./pages/LeaveDashboard";
import { LeaveDetail } from "./pages/LeaveDetail";
import { LeaveForm } from "./pages/LeaveForm";
import { LeaveList } from "./pages/LeaveList";
import { TicketDetail } from "./pages/TicketDetail";
import { TicketForm } from "./pages/TicketForm";
import { TicketList } from "./pages/TicketList";
import { PortalHome } from "./pages/PortalHome";
import { MyRequests } from "./pages/MyRequests";

function Centered({ children }: { children: ReactNode }) {
  return <div className="centered"><div className="card narrow"><div className="signin-logo"><Logo size={40} /></div>{children}</div></div>;
}

/** Route guard on the same capability the backend reports; the backend still rejects unauthorized calls. */
function Allow({ when, children }: { when: (ops: { ticket: EntityInfo["allowedOperations"]; category: Record<string, string> }) => boolean; children: ReactNode }) {
  const { caps } = useReady();
  const ok = when({ ticket: caps.ticket.allowedOperations, category: caps.category.allowedOperations });
  return ok ? <>{children}</> : <EmptyState title={vi.forbidden.title} hint={vi.forbidden.body} action={<Link className="btn" to="/">{vi.portal.home}</Link>} />;
}

const forbidden = () => (
  <EmptyState title={vi.forbidden.title} hint={vi.forbidden.body} action={<Link className="btn" to="/">{vi.portal.home}</Link>} />
);

/** Route guard: the application must appear in discovery for the caller (the backend still authorizes every call). */
function RequireApp({ app }: { app: "it" | "hr" }) {
  const { apps, moduleErrors, refreshAccess, user, csrf } = useSession();
  const error = moduleErrors?.[app];
  if (error) return <Alert tone="error" title={vi.portal[app]} actions={<Button onClick={() => void refreshAccess(app)}>{vi.common.retry}</Button>}>{messageFor(error)}</Alert>;
  const access = apps[app];
  if (!access) return forbidden();
  const operations = app === "it" ? [apps.it?.ticket.allowedOperations, apps.it?.category.allowedOperations] : apps.hr?.leave.allowedOperations;
  return <Outlet key={JSON.stringify([user.id, csrf, access.roles, operations])} />;
}

/** Same capability guard, for one operation of an HR entity. */
function AllowHr({ when, children }: { when: (ops: EntityInfo["allowedOperations"], roles: string[]) => boolean; children: ReactNode }) {
  const { apps } = useSession();
  return apps.hr && when(apps.hr.leave.allowedOperations, apps.hr.roles) ? <>{children}</> : forbidden();
}

function PersonalRequests() {
  const { apps, moduleErrors, user, csrf } = useSession();
  const it = apps.it?.ticket.allowedOperations;
  const hr = apps.hr?.leave.allowedOperations;
  if (!hasPersonalList(it) && !hasPersonalList(hr) && !moduleErrors?.it && !moduleErrors?.hr) return forbidden();
  const lifetime = JSON.stringify([user.id, csrf, it, hr, apps.it?.roles, apps.hr?.roles]);
  return <MyRequests key={lifetime} />;
}

export function App() {
  const { state, signIn, unresolvedWriteNotice } = useAuth();

  useEffect(() => {
    if (state.status === "anonymous") signIn();
  }, [state.status, signIn]);

  if (state.status === "loading") return <Centered><Spinner label={vi.auth.signingIn} /></Centered>;
  if (state.status === "anonymous") {
    return (
      <Centered>
        <h1>{vi.auth.signInTitle}</h1>
        <p>{vi.auth.signInBody}</p>
        <Button variant="primary" onClick={() => signIn()}>{vi.auth.signIn}</Button>
      </Centered>
    );
  }
  if (state.status === "error") {
    return <Centered><Alert tone="error" title={vi.errors.generic}>{messageFor(state.error)}</Alert><Button onClick={() => window.location.reload()}>{vi.common.retry}</Button></Centered>;
  }
  if (state.status === "no-access") {
    return <Centered><h1>{vi.auth.noAccessTitle}</h1><p>{vi.auth.noAccessBody}</p>{unresolvedWriteNotice && <Alert tone="warning">{vi.errors.unknownAccessLost}</Alert>}<SignOut /></Centered>;
  }
  if (state.expired) return <ExpiredDialog />;
  return (
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<PortalHome />} />
          <Route path="requests" element={<PersonalRequests />} />
          <Route element={<RequireApp app="it" />}>
          <Route path="it" element={<Dashboard />} />
          <Route path="my-requests" element={<Allow when={(o) => hasPersonalList(o.ticket)}><TicketList mode="mine" /></Allow>} />
          <Route path="tickets" element={<Allow when={(o) => o.ticket.read === "all"}><TicketList mode="queue" /></Allow>} />
          <Route path="tickets/new" element={<Allow when={(o) => Boolean(o.ticket.create)}><TicketForm mode="new" /></Allow>} />
          <Route path="tickets/:id" element={<Allow when={(o) => Boolean(o.ticket.read)}><TicketDetail /></Allow>} />
          <Route path="tickets/:id/edit" element={<Allow when={(o) => Boolean(o.ticket.update)}><TicketForm mode="edit" /></Allow>} />
          <Route path="categories" element={<Allow when={(o) => Boolean(o.category.read)}><Categories /></Allow>} />
          <Route path="audit" element={<Allow when={(o) => Boolean(o.ticket.audit)}><Audit /></Allow>} />
          </Route>
          <Route path="hr" element={<RequireApp app="hr" />}>
            <Route index element={<LeaveDashboard />} />
            <Route path="my-requests" element={<AllowHr when={hasPersonalList}><LeaveList mode="mine" /></AllowHr>} />
            <Route path="approvals" element={<AllowHr when={(o, roles) => o.read === "all" && roles.includes("manager")}><LeaveList mode="approvals" /></AllowHr>} />
            <Route path="requests" element={<AllowHr when={(o) => o.read === "all"}><LeaveList mode="all" /></AllowHr>} />
            <Route path="requests/new" element={<AllowHr when={(o) => Boolean(o.create)}><LeaveForm mode="new" /></AllowHr>} />
            <Route path="requests/:id" element={<AllowHr when={(o) => Boolean(o.read)}><LeaveDetail /></AllowHr>} />
            <Route path="requests/:id/edit" element={<AllowHr when={(o) => Boolean(o.update)}><LeaveForm mode="edit" /></AllowHr>} />
            <Route path="audit" element={<AllowHr when={(o) => Boolean(o.audit)}><LeaveAudit /></AllowHr>} />
          </Route>
          <Route path="*" element={<EmptyState title={vi.notFound.title} hint={vi.notFound.body} action={<Link className="btn" to="/">{vi.portal.home}</Link>} />} />
        </Route>
      </Routes>
  );
}

function SignOut() {
  const { signOut } = useAuth();
  return <Button onClick={() => void signOut()}>{vi.auth.signOut}</Button>;
}

/** Remove the previous session’s data before offering sign-in. */
function ExpiredDialog() {
  const { signIn, unresolvedWriteNotice } = useAuth();
  return (
    <div className="overlay" role="alertdialog" aria-modal="true" aria-labelledby="expired-t" aria-describedby="expired-b">
      <div className="card narrow">
        <h2 id="expired-t">{vi.auth.expiredTitle}</h2>
        <p id="expired-b">{vi.auth.expiredBody}</p>
        {unresolvedWriteNotice && <Alert tone="warning">{vi.errors.unknownAccessLost}</Alert>}
        <Button variant="primary" autoFocus onClick={() => signIn("/")}>{vi.auth.signIn}</Button>
      </div>
    </div>
  );
}
