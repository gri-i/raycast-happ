import {
  Action,
  ActionPanel,
  Color,
  Icon,
  Keyboard,
  launchCommand,
  LaunchType,
  showToast,
  Toast,
  Widget,
} from "@raycast/api";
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

  const isConnected = Boolean(status?.connected);
  const ringColor = isConnected ? Color.Green : Color.Red;
  const valueText = isConnected
    ? activeDisplayName
      ? `${activeFlag} ${activeDisplayName}`
      : "Connected"
    : "Disconnected";
  const subtitleText = isConnected
    ? activeSubTitle
      ? `Connected · ${activeSubTitle}`
      : "Connected"
    : activeDisplayName
      ? `${activeFlag} ${activeDisplayName}`
      : "Click to connect";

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

  const actionPanel = (
    <ActionPanel>
      {status?.installed !== false && (
        <Action
          title={isConnected ? "Disconnect VPN" : "Connect VPN"}
          icon={isConnected ? Icon.Power : Icon.Wifi}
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
  );

  return (
    <Widget.Gauges isLoading={isLoading} variant={Widget.Gauges.Variant.Ring} actions={actionPanel}>
      {error ? (
        <Widget.EmptyState title="Couldn't check Happ VPN" subtitle="Check Happ Desktop and reload" />
      ) : (
        <Widget.EmptyState
          title="Happ Desktop not installed"
          subtitle="Install Happ Desktop or set its path in preferences"
        />
      )}

      {status?.installed && (
        <Widget.Gauges.Item
          id="happ-vpn-toggle"
          title={isConnected ? "Happ VPN Connected" : "Happ VPN Disconnected"}
          value={valueText}
          subtitle={subtitleText}
          fraction={1}
          color={ringColor}
          icon={{ source: Icon.Power, tintColor: ringColor }}
          actions={actionPanel}
        />
      )}
    </Widget.Gauges>
  );
}
