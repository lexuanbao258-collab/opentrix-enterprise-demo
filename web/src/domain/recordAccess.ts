// SPDX-FileCopyrightText: 2026 OpenTrix ESM contributors
// SPDX-License-Identifier: Apache-2.0
import type { PlatformRecord, WorkflowInfo } from "../api/types";
import { ApiError } from "../api/client";
import { vi } from "../i18n/vi";

export function canWriteRecord(
  scope: string | undefined,
  userId: string,
  record: Pick<PlatformRecord<unknown>, "createdBy"> | null,
  workflow: Pick<WorkflowInfo, "editable"> | null,
): boolean {
  return Boolean(record && workflow?.editable === true
    && (scope === "all" || (scope === "own" && record.createdBy === userId)));
}

export function accessChanged(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

/** 404 intentionally does not disclose whether the record is missing or hidden. */
export function accessFailureMessage(error: unknown): string {
  return error instanceof ApiError && error.status === 404 ? vi.errors.notFound : vi.portal.permissionChanged;
}
