// SPDX-FileCopyrightText: 2026 OpenTrix ESM contributors
// SPDX-License-Identifier: Apache-2.0
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { configureClient } from "../api/client";
import { App } from "../App";
import { AuthProvider } from "../auth/AuthContext";
import { canWriteRecord } from "../domain/recordAccess";
import { EMPLOYEE_OPS, REQUESTER_OPS, USER_ID, hrCaps, leaveRequest, mockFetch, renderAt, sessionState, ticket, ticketEntity, type Call } from "../test/fixtures";
import { MyRequests } from "./MyRequests";
import { TicketList } from "./TicketList";

const dual = sessionState({
  it: { ops: REQUESTER_OPS, roles: ["requester"] },
  hr: { ops: EMPLOYEE_OPS, roles: ["employee"] },
});
const agent = sessionState({ it: { ops: { ...REQUESTER_OPS, read: "all" }, roles: ["requester", "agent"] } });
if (dual.status !== "ready" || agent.status !== "ready") throw new Error("Expected signed-in test fixtures");
const apps = [dual.apps.it!.app, hrCaps(EMPLOYEE_OPS, ["employee"]).app];
const hrEntity = dual.apps.hr!.leave;
const itEntity = ticketEntity(REQUESTER_OPS);
const itAll = ticketEntity({ ...REQUESTER_OPS, read: "all" });
const unavailable = [503, { code: "PLATFORM_UNAVAILABLE" }] as [number, unknown];
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const page = (items: unknown[], total = items.length) => ({ items, total, offset: 0, limit: 20 });
const isList = (call: Call) => /\/records(?:\?|$)/.test(call.url);
const defaultResponse = (call: Call): [number, unknown] => {
  if (call.url.endsWith("/bff/session")) return [200, { authenticated: true, user: dual.user, csrfToken: dual.csrf }];
  if (call.url.endsWith("/apps")) return [200, apps];
  if (call.url.endsWith("/entities/ticket")) return [200, itEntity];
  if (call.url.endsWith("/entities/leaveRequest")) return [200, hrEntity];
  if (call.url.endsWith("/entities/category")) return [200, { ...itEntity, allowedOperations: { read: "all" } }];
  return [200, page([])];
};
afterEach(() => configureClient({ csrf: null, onSessionExpired: () => undefined }));

describe("Yêu cầu của tôi", () => {
  it("merges at most 20, keeps full timestamp ordering and never renders record data", async () => {
    const it = Array.from({ length: 19 }, (_, index) => ticket({ id: id(index + 1) }));
    it.push(ticket({ id: id(22), createdAt: "2026-11-27T01:00:00.000000002Z" }));
    const hr = [leaveRequest({ id: id(21), createdAt: "2026-11-27T01:00:00.000000001Z" })];
    const calls = mockFetch((call) => isList(call) ? [200, page(call.url.includes("it-helpdesk") ? it : hr)] : defaultResponse(call));
    renderAt(<MyRequests />, { state: dual });
    const table = await screen.findByRole("table");
    await waitFor(() => expect(within(table).getAllByRole("link")[0]).toHaveAttribute("href", `/tickets/${id(22)}`));
    const links = within(table).getAllByRole("link");
    expect(links).toHaveLength(20);
    expect(links[1]).toHaveAttribute("href", `/hr/requests/${id(21)}`);
    expect(links[2]).toHaveAttribute("href", `/tickets/${id(1)}`);
    expect(screen.queryByText(/VPN lỗi|Về quê/)).not.toBeInTheDocument();
    expect(calls.filter(isList).map(({ url }) => url.split("?")[1])).toEqual(["limit=20&offset=0", "limit=20&offset=0"]);
  });

  it("links a source reporting all without making its list request", async () => {
    const calls = mockFetch((call) => call.url.endsWith("/entities/ticket") ? [200, itAll] : defaultResponse(call));
    renderAt(<MyRequests />, { state: dual });
    expect(await screen.findByRole("link", { name: "Xem phiếu CNTT của tôi" })).toHaveAttribute("href", "/my-requests");
    expect(await screen.findByText("Chưa có yêu cầu gần đây trong các nguồn tổng hợp.")).toBeInTheDocument();
    expect(calls.filter(isList).map(({ url }) => url)).toEqual([expect.stringContaining("hr-leave")]);
  });

  it.each([true, false])("discards the entire list when scope changes after the fetch, foreign row: %s", async (foreign) => {
    let metadata = 0;
    mockFetch((call) => {
      if (call.url.endsWith("/entities/ticket")) return [200, metadata++ === 0 ? itEntity : itAll];
      if (isList(call) && call.url.includes("it-helpdesk")) {
        return [200, page([ticket(), ...(foreign ? [ticket({ id: id(9), createdBy: "another-user" })] : [])])];
      }
      return defaultResponse(call);
    });
    renderAt(<MyRequests />, { state: dual });
    await screen.findByRole("link", { name: "Xem phiếu CNTT của tôi" });
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(metadata).toBe(2);
  });

  it("drops a source with foreign ownership even if post-fetch metadata still says own", async () => {
    mockFetch((call) => isList(call) && call.url.includes("it-helpdesk")
      ? [200, page([ticket(), ticket({ id: id(9), createdBy: "different-user" })])] : defaultResponse(call));
    renderAt(<MyRequests />, { state: dual });
    await screen.findByText("Quyền truy cập đã thay đổi. Vui lòng tải lại.");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("withholds unverified results and retries only the failed source", async () => {
    let itMetadata = 0;
    const calls = mockFetch((call) => {
      if (call.url.endsWith("/entities/ticket") && ++itMetadata === 2) return unavailable;
      if (isList(call) && call.url.includes("it-helpdesk")) return [200, page([ticket()])];
      if (isList(call) && call.url.includes("hr-leave")) return [200, page([leaveRequest()])];
      return defaultResponse(call);
    });
    renderAt(<MyRequests />, { state: dual });
    await screen.findByRole("alert");
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("link")).toHaveLength(1);
    expect(within(table).getByRole("link")).toHaveAttribute("href", expect.stringContaining("/hr/requests/"));
    await userEvent.click(screen.getByRole("button", { name: "Thử lại" }));
    await waitFor(() => expect(within(table).getAllByRole("link")).toHaveLength(2));
    expect(calls.filter((call) => isList(call) && call.url.includes("hr-leave"))).toHaveLength(1);
  });

  it("ignores an obsolete list response after navigating away", async () => {
    let resolveList!: (value: [number, unknown]) => void;
    const deferred = new Promise<[number, unknown]>((resolve) => { resolveList = resolve; });
    const calls = mockFetch((call) => isList(call) ? deferred : defaultResponse(call));
    renderAt(<App />, { path: "/requests", state: dual });
    await waitFor(() => expect(calls.filter(isList)).toHaveLength(2));
    await userEvent.click(within(screen.getByRole("navigation", { name: "Điều hướng chính" })).getByRole("link", { name: "Trang chủ" }));
    await act(async () => resolveList([200, page([ticket()])]));
    expect(screen.getByRole("heading", { name: "Trang chủ" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("applies ownership, search and state before paging a bounded scan", async () => {
    const records = [
      ...Array.from({ length: 21 }, (_, i) => ticket({ id: id(i + 1) })),
      ticket({ id: id(23), state: "SUBMITTED" }),
      ticket({ id: id(25), createdBy: "different-user" }),
    ];
    const calls = mockFetch(() => [200, page(records)]);
    renderAt(<TicketList mode="mine" />, { path: "/my-requests?state=DRAFT", state: agent });
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("link")).toHaveLength(20);
    await userEvent.click(screen.getByRole("button", { name: "Sau" }));
    expect(within(table).getByRole("link")).toHaveAttribute("href", `/tickets/${id(21)}`);
    expect(calls).toHaveLength(1);
    await userEvent.type(screen.getByRole("searchbox"), "VPN");
    await waitFor(() => expect(calls.at(-1)?.url).toContain("q=VPN"));
    expect(within(await screen.findByRole("table")).getAllByRole("link")).toHaveLength(20);
  });

  it.each([500, 501])("distinguishes true empty results from a scan capped at 500 (total %d)", async (total) => {
    const calls = mockFetch((call) => {
      const offset = Number(new URL(call.url, "http://example.test").searchParams.get("offset"));
      const items = offset === 500 ? [ticket({ id: id(501) })] : Array.from({ length: 100 }, (_, i) =>
        ticket({ id: id(offset + i + 1), createdBy: "different-user" }));
      return [200, page(items, total)];
    });
    renderAt(<TicketList mode="mine" />, { state: agent });
    await screen.findByText(total === 500 ? "Bạn chưa có yêu cầu nào." : "Chưa tìm thấy trong 500 bản ghi đã kiểm tra");
    expect(calls.map(({ url }) => Number(new URL(url, "http://example.test").searchParams.get("offset")))).toEqual([0, 100, 200, 300, 400]);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

describe("quyền cấp bản ghi", () => {
  const own = ticket();
  const other = ticket({ createdBy: "someone-else" });
  const editable = { editable: true };
  it("honors the operation scope independently from effective read", () => {
    expect(canWriteRecord("own", USER_ID, own, editable)).toBe(true);
    expect(canWriteRecord("own", USER_ID, other, editable)).toBe(false);
    expect(canWriteRecord("all", USER_ID, other, editable)).toBe(true);
    expect(canWriteRecord("all", USER_ID, own, { editable: false })).toBe(false);
    expect(canWriteRecord("unexpected", USER_ID, own, editable)).toBe(false);
    expect(canWriteRecord("all", USER_ID, null, editable)).toBe(false);
  });

  it("refuses a direct edit URL even when the agent may read the other draft", async () => {
    const calls = mockFetch((call) => call.url.endsWith("/workflow")
      ? [200, { editable: true, allowedActions: [] }] : [200, other]);
    renderAt(<App />, { path: `/tickets/${other.id}/edit`, state: agent });
    expect(await screen.findByText("Bạn không có quyền thực hiện thao tác này.")).toBeInTheDocument();
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(calls.map((call) => call.method)).toEqual(["GET", "GET"]);
  });
});

describe("trạng thái discovery", () => {
  it("keeps HR usable when IT metadata fails", async () => {
    mockFetch((call) => call.url.endsWith("/entities/ticket") ? unavailable : defaultResponse(call));
    render(<MemoryRouter><AuthProvider><App /></AuthProvider></MemoryRouter>);
    expect(await screen.findByRole("heading", { name: "Trang chủ" })).toBeInTheDocument();
    expect(screen.getByRole("main").querySelector('a[href="/hr/requests/new"]')).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it.each([200, 503])("distinguishes empty discovery from unavailable discovery (%d)", async (status) => {
    mockFetch((call) => call.url.endsWith("/apps") ? status === 200 ? [200, []] : unavailable : defaultResponse(call));
    render(<MemoryRouter><AuthProvider><App /></AuthProvider></MemoryRouter>);
    if (status === 200) expect(await screen.findByRole("heading", { name: "Tài khoản chưa được cấp quyền" })).toBeInTheDocument();
    else expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
});

describe("unresolved write after access changes", () => {
  it.each(["it", "hr"] as const)("keeps the warning after %s form is removed by refreshed discovery", async (module) => {
    let revoked = false;
    const user = userEvent.setup();
    const calls = mockFetch((call) => {
      if (call.method === "POST") return undefined; // lost acknowledgement
      if (call.url.includes("/records/") && !call.url.includes("/category/")) {
        revoked = true;
        return [403, { code: "FORBIDDEN" }];
      }
      if (call.url.endsWith("/apps") && revoked) return [200, []];
      if (call.url.includes("/category/records")) {
        return [200, page(dual.categories)];
      }
      return defaultResponse(call);
    });
    render(<MemoryRouter initialEntries={[module === "it" ? "/tickets/new" : "/hr/requests/new"]}><AuthProvider><App /></AuthProvider></MemoryRouter>);
    if (module === "it") {
      await user.type(await screen.findByLabelText("Tiêu đề"), "Private draft");
      await user.selectOptions(screen.getByLabelText("Danh mục"), "NETWORK");
      await user.type(screen.getByLabelText("Mô tả chi tiết"), "Private text");
    } else {
      await user.type(await screen.findByLabelText("Ngày bắt đầu"), "2026-12-21");
      await user.type(screen.getByLabelText(/^Lý do/), "Private text");
    }
    await user.click(screen.getByRole("button", { name: "Lưu nháp" }));
    await screen.findByText("Chưa xác nhận được kết quả");
    await user.click(screen.getByRole("button", { name: "Kiểm tra trạng thái" }));
    await screen.findByText(/Chưa xác nhận được kết quả của thao tác ghi trước đó/);
    // refreshAccess updates one module; its route is removed, the warning is outside that route.
    await screen.findByText("Không có quyền truy cập");
    expect(screen.queryByRole("form")).not.toBeInTheDocument();
    expect(screen.queryByText("Private text")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Gửi lại với cùng mã yêu cầu" })).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it.each(["it", "hr"] as const)("distinguishes a missing/hidden %s detail from permission denial and preserves the unresolved warning", async (module) => {
    let lost = false;
    const record = module === "it" ? ticket({ state: "SUBMITTED", version: 1 }) : leaveRequest({ state: "PENDING", version: 1 });
    const calls = mockFetch((call) => {
      if (call.method === "POST") { lost = true; return undefined; }
      if (call.url.endsWith("/workflow")) return [200, { editable: false, allowedActions: [{ id: module === "it" ? "cancel" : "withdraw" }] }];
      if (call.url.endsWith("/history")) return [200, []];
      if (call.url.endsWith("/records/" + record.id)) return lost ? [404, { code: "NOT_FOUND" }] : [200, record];
      return defaultResponse(call);
    });
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={[module === "it" ? "/tickets/" + record.id : "/hr/requests/" + record.id]}><AuthProvider><App /></AuthProvider></MemoryRouter>);
    const label = module === "it" ? "Hủy yêu cầu" : "Rút đơn";
    await user.click(await screen.findByRole("button", { name: label }));
    const dialog = document.querySelector("dialog")!;
    expect(dialog).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: label, hidden: true }));
    await screen.findByText("Chưa xác nhận được kết quả");
    await user.click(screen.getByRole("button", { name: "Kiểm tra trạng thái" }));
    await screen.findByText("Không tìm thấy dữ liệu hoặc bạn không có quyền xem.");
    expect(await screen.findByText(/Chưa xác nhận được kết quả của thao tác ghi trước đó/)).toBeInTheDocument();
    expect(screen.queryByText("VPN lỗi")).not.toBeInTheDocument();
    expect(screen.queryByTestId("leave-reason")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: label })).not.toBeInTheDocument();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });
});
