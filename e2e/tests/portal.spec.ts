// SPDX-FileCopyrightText: 2026 OpenTrix ESM contributors
// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "@playwright/test";
import { apiLogin, HR, IT } from "../support/api";
import { shot } from "../support/shots";
import { statePath } from "../support/state";

test.skip(process.env.ESM_STACK_PROJECT !== "opentrix-esm-rc2", "RC2 identities are scoped to the isolated project");

const RUN = Date.now().toString(36);

test("one employee session creates and tracks requests in both services", async ({ browser }) => {
  const context = await browser.newContext({ storageState: statePath("portalEmployee") });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Trang chủ" })).toBeVisible();
    const main = page.getByRole("main");
    await expect(main.locator('a[href="/it"]')).toBeVisible();
    await expect(main.locator('a[href="/hr"]')).toBeVisible();
    const session = await (await page.request.get("/bff/session")).json();
    const apps = await (await page.request.get("/bff/api/v1/apps")).json();
    expect(Object.fromEntries(apps.map((app: { id: string; callerRoles: string[] }) => [app.id, app.callerRoles]))).toEqual({
      [IT]: ["requester"], [HR]: ["employee"],
    });
    await shot(page, "rc2-portal-home");

    await main.locator('a[href="/tickets/new"]').click();
    await page.getByLabel("Tiêu đề").fill(`Phiếu RC2 ${RUN}`);
    await page.getByLabel("Danh mục").selectOption("NETWORK");
    await page.getByLabel("Mô tả chi tiết").fill("Dữ liệu tổng hợp cho kiểm thử.");
    await page.getByRole("button", { name: "Gửi yêu cầu" }).click();
    await expect(page.locator("[data-state='SUBMITTED']")).toBeVisible();
    const ticketPath = new URL(page.url()).pathname;

    await page.getByRole("navigation", { name: "Điều hướng chính" }).locator('a[href="/hr/requests/new"]').click();
    await page.getByLabel("Loại nghỉ").selectOption("ANNUAL");
    await page.getByLabel("Ngày bắt đầu").fill("2026-12-21");
    await page.getByLabel("Số ngày nghỉ").fill("2");
    await page.getByLabel("Lý do", { exact: true }).fill("Dữ liệu tổng hợp cho kiểm thử.");
    await page.getByRole("button", { name: "Gửi duyệt" }).click();
    await expect(page.locator("[data-state='PENDING']")).toBeVisible();
    await expect(page.getByRole("button", { name: "Phê duyệt" })).toHaveCount(0);
    const leavePath = new URL(page.url()).pathname;
    const after = await (await page.request.get("/bff/session")).json();
    expect(after.user.id).toBe(session.user.id);
    expect(after.csrfToken).toBe(session.csrfToken);

    for (const [app, entity, id] of [[IT, "ticket", ticketPath.split("/").at(-1)], [HR, "leaveRequest", leavePath.split("/").at(-1)]]) {
      const record = await (await page.request.get(`/bff/api/v1/apps/${app}/entities/${entity}/records/${id}`)).json();
      expect(record.createdBy).toBe(session.user.id);
    }
    const listRequests: string[] = [];
    page.on("request", (req) => {
      if (/\/entities\/(ticket|leaveRequest)\/records\?/.test(req.url())) listRequests.push(req.url());
    });
    await page.getByRole("navigation", { name: "Điều hướng chính" }).getByRole("link", { name: "Yêu cầu của tôi", exact: true }).click();
    const recent = page.getByRole("table");
    await expect(recent.locator(`a[href="${ticketPath}"]`)).toBeVisible();
    await expect(recent.locator(`a[href="${leavePath}"]`)).toBeVisible();
    expect(listRequests).toHaveLength(2);
    expect(listRequests.every((url) => url.endsWith("?limit=20&offset=0"))).toBe(true);
    await expect(recent).not.toContainText("Dữ liệu tổng hợp");
    await shot(page, "rc2-my-requests");
    await recent.locator(`a[href="${leavePath}"]`).click();
    await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Yêu cầu của tôi" })).toHaveAttribute("href", "/requests");
    await page.reload();
    await expect(page.locator("[data-state='PENDING']")).toBeVisible();
    await page.goBack();
    await expect(recent.locator(`a[href="${leavePath}"]`)).toBeVisible();
  } finally {
    await context.close();
  }
});

test("the multi-role agent sees personal and workflow actions in their proper scope", async ({ browser }) => {
  const agent = await apiLogin("agentRequester");
  const requester = await apiLogin("requester2");
  const assigned = await apiLogin("agent");
  const context = await browser.newContext({ storageState: statePath("agentRequester") });
  try {
    const data = { description: "Dữ liệu tổng hợp.", categoryCode: "NETWORK", priority: "NORMAL" };
    const mine = await agent.create("ticket", { ...data, title: `RC2 own ${RUN}` });
    const other = await requester.create("ticket", { ...data, title: `RC2 other ${RUN}` });
    expect([mine.status, other.status]).toEqual([201, 201]);
    const otherPath = `/entities/ticket/records/${other.body.id}`;
    expect((await agent.put(otherPath, { expectedVersion: 0, data: other.body.data })).status).toBe(403);
    expect((await agent.call("DELETE", `${otherPath}?expectedVersion=0`)).status).toBe(403);
    expect((await agent.transition("ticket", mine.body.id, "submit", 0)).status).toBe(200);
    expect((await agent.transition("ticket", mine.body.id, "start", 1)).status).toBe(403);
    expect((await assigned.transition("ticket", mine.body.id, "start", 1)).status).toBe(200);
    expect((await agent.transition("ticket", mine.body.id, "resolve", 2)).status).toBe(403);
    expect((await assigned.transition("ticket", mine.body.id, "resolve", 2)).status).toBe(200);
    expect((await agent.transition("ticket", mine.body.id, "confirm", 3)).status).toBe(200);

    const page = await context.newPage();
    const listRequests: string[] = [];
    page.on("request", (req) => {
      if (/\/entities\/(ticket|leaveRequest)\/records\?/.test(req.url())) listRequests.push(req.url());
    });
    await page.goto("/requests");
    await expect(page.getByRole("main").getByRole("link", { name: "Xem phiếu CNTT của tôi" })).toBeVisible();
    await expect.poll(() => listRequests.length).toBe(1);
    expect(listRequests[0]).toContain(HR);
    await page.getByRole("main").getByRole("link", { name: "Xem phiếu CNTT của tôi" }).click();
    await expect(page.locator(`main a[href="/tickets/${mine.body.id}"]`)).toBeVisible();
    await expect(page.locator(`main a[href="/tickets/${other.body.id}"]`)).toHaveCount(0);
    await page.goto("/tickets");
    const row = page.getByRole("row").filter({ has: page.locator(`a[href="/tickets/${mine.body.id}"]`) });
    await expect(row).toContainText("Của bạn");
    await expect(page.locator(`main a[href="/tickets/${other.body.id}"]`)).toBeVisible();
    await page.goto(`/tickets/${other.body.id}/edit`);
    await expect(page.getByText("Bạn không có quyền thực hiện thao tác này.")).toBeVisible();
    await expect(page.getByRole("form")).toHaveCount(0);
    await shot(page, "rc2-edit-denied");
  } finally {
    await Promise.all([agent.dispose(), requester.dispose(), assigned.dispose(), context.close()]);
  }
});

test("stale own metadata does not publish the real broader API response", async ({ browser }) => {
  const foreign = await apiLogin("requester2");
  const context = await browser.newContext({ storageState: statePath("agentRequester") });
  try {
    const created = await foreign.create("ticket", {
      title: `RC2 race ${RUN}`, description: "Dữ liệu tổng hợp.", categoryCode: "NETWORK", priority: "NORMAL",
    });
    expect(created.status).toBe(201);
    const page = await context.newPage();
    let metadata = 0;
    await page.route("**/it-helpdesk/entities/ticket", async (route) => {
      const response = await route.fetch();
      if (++metadata === 2) {
        const current = await response.json();
        await route.fulfill({ response, json: { ...current, allowedOperations: { ...current.allowedOperations, read: "own" } } });
      } else {
        await route.fulfill({ response });
      }
    });
    const broadened = page.waitForResponse((response) => response.url().includes("/ticket/records?limit=20&offset=0"));
    await page.goto("/requests");
    const response = await broadened;
    expect((await response.json()).items.some((item: { id: string }) => item.id === created.body.id)).toBe(true);
    await expect(page.getByRole("main").getByRole("link", { name: "Xem phiếu CNTT của tôi" })).toBeVisible();
    expect(metadata).toBe(3);
    await expect(page.locator(`main a[href="/tickets/${created.body.id}"]`)).toHaveCount(0);
  } finally {
    await Promise.all([foreign.dispose(), context.close()]);
  }
});

test("a valid account without ESM roles has no discovery or direct route access", async ({ browser }) => {
  const context = await browser.newContext({ storageState: statePath("noAccess") });
  try {
    const page = await context.newPage();
    await page.goto("/hr/requests/new");
    await expect(page.getByRole("heading", { name: "Tài khoản chưa được cấp quyền" })).toBeVisible();
    expect(await (await page.request.get("/bff/api/v1/apps")).json()).toEqual([]);
    await expect(page.getByRole("navigation", { name: "Điều hướng chính" })).toHaveCount(0);
    await expect(page.getByRole("form")).toHaveCount(0);
  } finally {
    await context.close();
  }
});
