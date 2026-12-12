import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";

export const NETWORK_REPOSITORY_URL =
  "https://github.com/slxar/ccswitch_network";
export const NETWORK_RELEASES_URL = `${NETWORK_REPOSITORY_URL}/releases`;

export interface UpdateInfo {
  currentVersion: string;
  availableVersion: string;
  notes?: string;
  releaseUrl?: string;
  hasUpdater?: boolean;
}

/** 自动更新在后台下好、等用户确认安装的版本（后端 `app_update::ReadyUpdate`）。 */
export interface ReadyUpdate {
  version: string;
  notes?: string | null;
}

/** 后端 `app_update::AutoUpdateStatus`。 */
export interface AutoUpdateStatus {
  /** 这台机器能不能自动安装（便携版、Linux 非 AppImage 不行） */
  supported: boolean;
  /** 自动下载开关是否打开 */
  enabled: boolean;
  downloading: boolean;
  ready: ReadyUpdate | null;
  /** 有应用在用路由服务：重启会切断进行中的请求 */
  routingInUse: boolean;
}

/** 待安装版本变了的事件，载荷是 {@link ReadyUpdate}；null 表示下好的版本被撤回 */
export const UPDATE_READY_EVENT = "app-update-ready";

export async function getCurrentVersion(): Promise<string> {
  try {
    return await getVersion();
  } catch {
    return "";
  }
}

interface NetworkRelease {
  version: string;
  url: string;
  notes?: string | null;
  isNewer: boolean;
  hasUpdater: boolean;
}

type UpdateCheck =
  | { status: "up-to-date" | "unpublished" }
  | { status: "available"; info: UpdateInfo };

export type UpdateCheckStatus = UpdateCheck["status"];

export async function checkForUpdate(): Promise<UpdateCheck> {
  const release = await invoke<NetworkRelease | null>("check_network_release");
  if (!release) return { status: "unpublished" };
  if (!release.isNewer) return { status: "up-to-date" };

  return {
    status: "available",
    info: {
      currentVersion: await getCurrentVersion(),
      availableVersion: release.version,
      notes: release.notes ?? undefined,
      releaseUrl: release.url,
      hasUpdater: release.hasUpdater,
    },
  };
}
