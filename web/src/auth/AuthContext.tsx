// SPDX-FileCopyrightText: 2026 OpenTrix ESM contributors
// SPDX-License-Identifier: Apache-2.0
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError, configureClient, discoverApps, HR_APP, hrApi, IT_APP } from "../api/client";
import type { AppInfo, Category, EntityInfo, PlatformRecord } from "../api/types";

export interface User {
  /** Canonical Platform actor ID derived from the verified issuer and subject. */
  id: string;
  name: string;
  username: string;
}

export interface Capabilities {
  app: AppInfo;
  ticket: EntityInfo;
  category: EntityInfo;
  roles: string[];
  /** Role names that decide what the navigation offers. The backend still authorizes every call. */
  has: (role: string) => boolean;
}

/** What the caller may use in the HR Leave application (from discovery and `allowedOperations`). */
export interface LeaveCapabilities {
  app: AppInfo;
  leave: EntityInfo;
  roles: string[];
  has: (role: string) => boolean;
}

/** An application is `null` when discovery shows the caller holds no role in it. */
export interface Apps {
  it: Capabilities | null;
  hr: LeaveCapabilities | null;
}

export type Module = keyof Apps;

export function hasPersonalList(operations: EntityInfo["allowedOperations"] | undefined): boolean {
  return Boolean(operations?.create && (operations.read === "own" || operations.read === "all"));
}
type ModuleErrors = Partial<Record<Module, unknown>>;

type State =
  | { status: "loading" }
  | { status: "anonymous" }
  | { status: "error"; error: unknown }
  | { status: "no-access"; user: User; csrf: string }
  | { status: "ready"; user: User; csrf: string; apps: Apps; categories: PlatformRecord<Category>[]; expired: boolean; moduleErrors?: ModuleErrors };

interface AuthApi {
  state: State;
  signIn: (returnTo?: string) => void;
  signOut: () => Promise<void>;
  reloadCategories: () => Promise<void>;
  refreshAccess: (module: Module) => Promise<void>;
  unresolvedWriteNotice: boolean;
  markUnresolvedWrite: () => void;
}

const Context = createContext<AuthApi | null>(null);
/** Exposed so tests can render pages with a prepared signed-in state. */
export const AuthContext = Context;
export type { AuthApi, State as AuthState };

export function useAuth(): AuthApi {
  const value = useContext(Context);
  if (!value) throw new Error("AuthProvider missing");
  return value;
}

/** Signed-in state with the caller's applications; works for users who hold roles in only some of them. */
export function useSession() {
  const { state, ...rest } = useAuth();
  if (state.status !== "ready") throw new Error("Not signed in");
  return { ...state, ...rest };
}

/** For IT Helpdesk pages. They are only rendered behind a guard that checked `apps.it`. */
export function useReady() {
  const session = useSession();
  if (!session.apps.it) throw new Error("IT Helpdesk is not available to this user");
  return { ...session, caps: session.apps.it };
}

/** For HR Leave pages (rendered only behind the `apps.hr` guard). */
export function useHr() {
  const session = useSession();
  if (!session.apps.hr) throw new Error("HR Leave is not available to this user");
  return { ...session, hr: session.apps.hr };
}

async function loadIt(app: AppInfo | undefined) {
  if (!app) return null;
  const [ticket, category] = await Promise.all([api.entity("ticket"), api.entity("category")]);
  return { app, ticket, category, roles: app.callerRoles, has: (role: string) => app.callerRoles.includes(role) };
}

async function loadHr(app: AppInfo | undefined) {
  if (!app) return null;
  const leave = await hrApi.entity("leaveRequest");
  return { app, leave, roles: app.callerRoles, has: (role: string) => app.callerRoles.includes(role) };
}

function loginUrl(returnTo?: string) {
  const target = returnTo ?? `${window.location.pathname}${window.location.search}`;
  return `/bff/login?returnTo=${encodeURIComponent(target)}`;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: "loading" });
  // Session-local warning only: never retain a record, payload or identity after access is lost.
  const [unresolvedWriteNotice, setUnresolvedWriteNotice] = useState(false);
  const markUnresolvedWrite = useCallback(() => setUnresolvedWriteNotice(true), []);
  const accessRequest = useRef({ it: 0, hr: 0 });

  const expire = useCallback(() => {
    accessRequest.current.it++;
    accessRequest.current.hr++;
    configureClient({ csrf: null });
    setState((current) => (current.status === "ready" ? { ...current, expired: true } : current.status === "no-access" ? { status: "anonymous" } : current));
  }, []);

  const loadCategories = useCallback(async () => {
    const page = await api.list<Category>("category", { limit: 100 });
    return page.items;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let session;
      try {
        const response = await fetch("/bff/session", { credentials: "same-origin" });
        if (!response.ok) throw new Error("Session lookup failed");
        session = await response.json();
      } catch (error) {
        if (!cancelled) setState({ status: "error", error });
        return;
      }
      if (cancelled) return;
      if (!session?.authenticated) {
        configureClient({ csrf: null, onSessionExpired: expire });
        return setState({ status: "anonymous" });
      }
      configureClient({ csrf: session.csrfToken, onSessionExpired: expire });
      const user: User = session.user;
      try {
        const visible = new Map((await discoverApps()).map((app) => [app.id, app]));
        if (cancelled) return;
        if (!visible.has(IT_APP) && !visible.has(HR_APP)) return setState({ status: "no-access", user, csrf: session.csrfToken });
        const [itResult, hrResult] = await Promise.allSettled([loadIt(visible.get(IT_APP)), loadHr(visible.get(HR_APP))]);
        const moduleErrors: ModuleErrors = {};
        for (const [module, result] of [["it", itResult], ["hr", hrResult]] as const) {
          if (result.status !== "rejected") continue;
          if (result.reason instanceof ApiError && result.reason.status === 401) throw result.reason;
          moduleErrors[module] = result.reason;
        }
        const it = itResult.status === "fulfilled" ? itResult.value : null;
        const hr = hrResult.status === "fulfilled" ? hrResult.value : null;
        const categories = it?.category.allowedOperations.read ? await loadCategories().catch((error) => {
          if (error instanceof ApiError && error.status === 401) throw error;
          return [];
        }) : [];
        if (cancelled) return;
        setState({ status: "ready", user, csrf: session.csrfToken, categories, expired: false, apps: { it, hr }, moduleErrors });
      } catch (failure) {
        if (cancelled) return;
        if (failure instanceof ApiError && failure.status === 401) setState({ status: "anonymous" });
        else setState({ status: "error", error: failure });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [expire, loadCategories]);

  const refreshAccess = useCallback(async (module: Module) => {
    const request = ++accessRequest.current[module];
    let next: Partial<Apps>;
    let error: unknown;
    let categories: PlatformRecord<Category>[] = [];
    try {
      const visible = await discoverApps();
      if (module === "it") {
        const it = await loadIt(visible.find((app) => app.id === IT_APP));
        next = { it };
        if (it?.category.allowedOperations.read) categories = await loadCategories().catch((failure) => {
          if (failure instanceof ApiError && failure.status === 401) throw failure;
          return [];
        });
      } else {
        next = { hr: await loadHr(visible.find((app) => app.id === HR_APP)) };
      }
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) return;
      next = module === "it" ? { it: null } : { hr: null };
      error = failure;
    }
    setState((current) => {
      if (current.status !== "ready" || current.expired || request !== accessRequest.current[module]) return current;
      const apps = { ...current.apps, ...next };
      const moduleErrors = { ...current.moduleErrors, [module]: error };
      if (!apps.it && !apps.hr && !moduleErrors.it && !moduleErrors.hr) {
        return { status: "no-access", user: current.user, csrf: current.csrf };
      }
      return { ...current, apps, moduleErrors, categories: module === "it" ? categories : current.categories };
    });
  }, [loadCategories]);

  const signIn = useCallback((returnTo?: string) => window.location.assign(loginUrl(returnTo)), []);

  const signOut = useCallback(async () => {
    setUnresolvedWriteNotice(false);
    accessRequest.current.it++;
    accessRequest.current.hr++;
    setState({ status: "loading" });
    try {
      const response = await fetch("/bff/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-CSRF-Token": state.status === "ready" || state.status === "no-access" ? state.csrf : "" },
      });
      const body = response.ok ? await response.json() : null;
      window.location.assign(body?.logoutUrl ?? "/");
    } catch {
      window.location.assign("/");
    }
  }, [state]);

  const reloadCategories = useCallback(async () => {
    const categories = await loadCategories();
    setState((current) => (current.status === "ready" ? { ...current, categories } : current));
  }, [loadCategories]);

  const value = useMemo(() => ({ state, signIn, signOut, reloadCategories, refreshAccess, unresolvedWriteNotice, markUnresolvedWrite }), [state, signIn, signOut, reloadCategories, refreshAccess, unresolvedWriteNotice, markUnresolvedWrite]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
