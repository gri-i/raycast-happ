import { Action, ActionPanel, Icon, Keyboard, launchCommand, LaunchType, showToast, Toast, Widget } from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { getCountryFlag, recordDiscoveredServer } from "../lib/countries";
import { normalizeServerNameToEnglish } from "../lib/country-names";
import { getHappStatus, triggerHappAction, waitForConnectionState } from "../lib/happ";

export default function VpnStatusWidget() {
  const {
    data: status,
    error,
    isLoading,
    revalidate,
  } = useCachedPromise(
    async () => {
      const current = await getHappStatus();
      if (current.activeServer) {
        await recordDiscoveredServer(current.activeServer, current.subscriptions);
      }
      return current;
    },
    [],
    { keepPreviousData: true },
  );

  const activeRawName = status?.activeServer?.name ?? null;
  const activeDisplayName = activeRawName ? normalizeServerNameToEnglish(activeRawName) : null;
  const activeFlag = activeRawName ? getCountryFlag(activeRawName) : "🌐";
  const activeSubTitle = status?.subscriptions.find((s) => s.id === status.activeServer?.subscriptionId)?.title ?? null;

  let title = "Checking Happ VPN...";
  let subtitle: string | undefined;

  if (error && !status) {
    title = "Couldn't check Happ VPN";
    subtitle = "Check Happ Desktop and reload";
  } else if (status && !status.installed) {
    title = "Happ Desktop not installed";
    subtitle = "Install Happ Desktop or configure its path in preferences";
  } else if (status?.connected) {
    title = activeDisplayName ? `Connected · ${activeFlag} ${activeDisplayName}` : "Happ VPN Connected";
    subtitle =
      [
        activeSubTitle,
        status.activeServer?.host ? `${status.activeServer.host}:${status.activeServer.port ?? 443}` : null,
        status.coreProcesses.length > 0 ? `Core: ${status.coreProcesses.join(", ")}` : null,
      ]
        .filter(Boolean)
        .join(" · ") || "Tunnel active";
  } else if (status) {
    title = "Happ VPN Disconnected";
    subtitle = activeDisplayName
      ? `Last server: ${activeFlag} ${activeDisplayName}`
      : "Click or press Enter to connect";
  }

  async function handleToggleConnection() {
    const current = status ?? (await getHappStatus());
    if (!current.installed) {
      throw new Error("Happ Desktop is not installed.");
    }

    const targetConnected = !current.connected;
    const toast = await showToast({
      style: Toast.Style.Animated,
      title: targetConnected ? "Connecting Happ VPN..." : "Disconnecting Happ VPN...",
    });

    await triggerHappAction(targetConnected ? "connect" : "disconnect");
    const updated = await waitForConnectionState(targetConnected);
    if (updated.activeServer) {
      await recordDiscoveredServer(updated.activeServer, updated.subscriptions);
    }
    await revalidate();

    if (updated.connected !== targetConnected) {
      await toast.hide();
      throw new Error(
        targetConnected
          ? "Timed out waiting for Happ VPN to connect."
          : "Timed out waiting for Happ VPN to disconnect.",
      );
    }

    const serverLabel =
      targetConnected && updated.activeServer?.name
        ? `: ${normalizeServerNameToEnglish(updated.activeServer.name)}`
        : "";
    toast.style = Toast.Style.Success;
    toast.title = targetConnected ? `Connected${serverLabel}` : "Disconnected";
  }

  return (
    <Widget.Status
      isLoading={isLoading}
      title={title}
      subtitle={subtitle}
      actions={
        <ActionPanel>
          {status?.installed !== false && (
            <Action
              title={status?.connected ? "Disconnect VPN" : "Connect VPN"}
              icon={status?.connected ? Icon.Power : Icon.Wifi}
              onAction={handleToggleConnection}
            />
          )}
          <Action
            title="Select Country"
            icon={Icon.Globe}
            onAction={() => launchCommand({ name: "countries", type: LaunchType.UserInitiated })}
          />
          <Action
            title="Test Ping"
            icon={Icon.Bolt}
            onAction={() => launchCommand({ name: "ping", type: LaunchType.UserInitiated })}
          />
          <Action
            title="Open VPN Control"
            icon={Icon.AppWindowList}
            onAction={() => launchCommand({ name: "index", type: LaunchType.UserInitiated })}
          />
          <Action
            title="Reload"
            icon={Icon.ArrowClockwise}
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={revalidate}
          />
        </ActionPanel>
      }
    />
  );
}
