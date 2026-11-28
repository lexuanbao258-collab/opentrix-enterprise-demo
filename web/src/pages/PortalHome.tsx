// SPDX-FileCopyrightText: 2026 OpenTrix ESM contributors
// SPDX-License-Identifier: Apache-2.0
import { CalendarDays, Headset } from "lucide-react";
import { Link } from "react-router-dom";
import { useSession } from "../auth/AuthContext";
import { Alert, Button, PageHeader } from "../components/ui";
import { messageFor } from "../domain/errors";
import { vi } from "../i18n/vi";

export function PortalHome() {
  const { apps, moduleErrors, refreshAccess } = useSession();
  return (
    <>
      <PageHeader title={vi.portal.home} subtitle={vi.portal.homeSubtitle} />
      <div className="portal-grid">
        {(["it", "hr"] as const).map((module) => {
          const app = apps[module];
          const error = moduleErrors?.[module];
          const isIt = module === "it";
          const Icon = isIt ? Headset : CalendarDays;
          if (error) return <Alert key={module} tone="error" title={vi.portal[module]} actions={
            <Button onClick={() => void refreshAccess(module)}>{vi.common.retry}</Button>
          }>{messageFor(error)}</Alert>;
          if (!app) return null;
          const title = app.app.name.vi ?? (isIt ? vi.app.itName : vi.app.hrName);
          const canCreate = isIt ? apps.it?.ticket.allowedOperations.create : apps.hr?.leave.allowedOperations.create;
          return (
            <section className="card portal-service" key={module}>
              <Icon size={26} aria-hidden="true" />
              <h2><Link to={isIt ? "/it" : "/hr"}>{title}</Link></h2>
              {canCreate && <p className="muted">{isIt ? vi.portal.itHint : vi.portal.hrHint}</p>}
              <div className="portal-links">
                {canCreate && <Link className="btn btn-primary" to={isIt ? "/tickets/new" : "/hr/requests/new"}>
                  {isIt ? vi.nav.newRequest : vi.nav.hrNew}
                </Link>}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
