import {
  Action,
  ActionPanel,
  Color,
  getPreferenceValues,
  Icon,
  Keyboard,
  launchCommand,
  LaunchType,
  showToast,
  Toast,
  Widget,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { isEntryActive } from "../countries";
import {
  CountryServerEntry,
  getEntryDisplayName,
  loadSubscriptionCatalog,
  recordDiscoveredServer,
  resolveHappMatchNames,
  stripLeadingFlag,
  SubscriptionGroup,
} from "../lib/countries";
import { normalizeServerNameToEnglish } from "../lib/country-names";
import { getHappStatus, switchHappServerAndConnect, triggerHappAction, waitForConnectionState } from "../lib/happ";
import { formatPingValue, getPingColor, pingAllServers, ServerTcpPingResult } from "../lib/ping";

const MAX_WIDGET_ITEMS = 12;

interface RankedCountryItem {
  widgetId: string;
  entry: CountryServerEntry;
  group: SubscriptionGroup | undefined;
  ping: ServerTcpPingResult | undefined;
  active: boolean;
}

export default function QuickCountriesWidget() {
  const { layout } = getPreferenceValues<Preferences.Widgets.QuickCountries>();

  const { data, error, isLoading, revalidate } = useCachedPromise(
    async () => {
      const status = await getHappStatus();
      if (!status.installed) {
        return {
          status,
          groups: [] as SubscriptionGroup[],
          presetCountries: [] as CountryServerEntry[],
          pingById: {} as Record<string, ServerTcpPingResult>,
        };
      }
      const catalog = await loadSubscriptionCatalog(status);
      const testable = catalog.allServers.filter((s) => Boolean(s.host)).slice(0, 24);
      const pings = testable.length > 0 ? await pingAllServers(testable, status, 8) : { byId: {}, fastest: null };
      return {
        status,
        groups: catalog.groups,
        presetCountries: catalog.presetCountries,
        pingById: pings.byId,
      };
    },
    [],
    { keepPreviousData: true },
  );

  const status = data?.status;
  const groups = data?.groups ?? [];
  const presetCountries = data?.presetCountries ?? [];
  const pingById = data?.pingById ?? {};

  const defaultGroup = groups.find((g) => g.subscriptionId === status?.activeServer?.subscriptionId) ?? groups[0];

  const rankedItems: RankedCountryItem[] = [];
  if (status?.installed) {
    const candidates: Array<{ entry: CountryServerEntry; group: SubscriptionGroup | undefined }> = [];
    for (const group of groups) {
      for (const srv of group.servers) {
        candidates.push({ entry: srv, group });
      }
    }
    if (candidates.length < MAX_WIDGET_ITEMS) {
      for (const preset of presetCountries) {
        candidates.push({ entry: preset, group: defaultGroup });
      }
    }

    candidates.sort((a, b) => {
      const activeA = isEntryActive(a.entry, status);
      const activeB = isEntryActive(b.entry, status);
      if (activeA !== activeB) return activeA ? -1 : 1;

      const latA = pingById[a.entry.id]?.latencyMs ?? Number.POSITIVE_INFINITY;
      const latB = pingById[b.entry.id]?.latencyMs ?? Number.POSITIVE_INFINITY;
      if (latA !== latB) return latA - latB;

      const hostA = Boolean(a.entry.host);
      const hostB = Boolean(b.entry.host);
      if (hostA !== hostB) return hostA ? -1 : 1;

      return 0;
    });

    const usedIds = new Set<string>();
    for (const { entry, group } of candidates) {
      if (rankedItems.length >= MAX_WIDGET_ITEMS) break;
      const baseId = `${group?.key ?? "preset"}:${entry.id}`;
      if (usedIds.has(baseId)) continue;
      usedIds.add(baseId);
      rankedItems.push({
        widgetId: baseId,
        entry,
        group,
        ping: pingById[entry.id],
        active: isEntryActive(entry, status),
      });
    }
  }

  const fastestItem = rankedItems.reduce<RankedCountryItem | null>((best, current) => {
    const ms = current.ping?.latencyMs;
    if (ms === null || ms === undefined) return best;
    if (!best || ms < (best.ping?.latencyMs ?? Number.POSITIVE_INFINITY)) return current;
    return best;
  }, null);

  async function handleConnectItem(item: RankedCountryItem) {
    const displayName = getEntryDisplayName(item.entry);

    if (item.active && status?.connected) {
      const toast = await showToast({
        style: Toast.Style.Animated,
        title: "Disconnecting Happ VPN...",
      });
      await triggerHappAction("disconnect");
      const updated = await waitForConnectionState(false);
      await revalidate();
      if (updated.connected) {
        await toast.hide();
        throw new Error("Timed out waiting for Happ VPN to disconnect.");
      }
      toast.style = Toast.Style.Success;
      toast.title = "Happ VPN Disconnected";
      return;
    }

    const effectiveGroup = item.group ?? defaultGroup;
    const effectiveSubId = item.entry.subscriptionId ?? effectiveGroup?.subscriptionId ?? null;
    const { primaryName, fallbackName } = resolveHappMatchNames(item.entry, effectiveGroup);

    const toast = await showToast({
      style: Toast.Style.Animated,
      title: `Connecting to ${item.entry.flag} ${displayName}...`,
    });

    const updated = await switchHappServerAndConnect({
      name: primaryName,
      fallbackName,
      host: item.entry.host,
      port: item.entry.port,
      serverId: item.entry.serverId,
      subscriptionId: effectiveSubId,
      guid: item.entry.guid,
    });

    if (updated.activeServer) {
      await recordDiscoveredServer(updated.activeServer, updated.subscriptions);
    }
    await revalidate();

    const resolvedRaw = updated.activeServer?.name ? stripLeadingFlag(updated.activeServer.name) : null;
    const resolvedDisplay = resolvedRaw ? normalizeServerNameToEnglish(resolvedRaw) : displayName;
    const matched =
      !resolvedDisplay ||
      resolvedDisplay.toLowerCase().includes(item.entry.nameEn.toLowerCase()) ||
      item.entry.nameEn.toLowerCase().includes(resolvedDisplay.toLowerCase()) ||
      (Boolean(item.entry.host) && updated.activeServer?.host?.toLowerCase() === item.entry.host?.toLowerCase());

    if (!matched && resolvedDisplay) {
      await toast.hide();
      throw new Error(
        `"${displayName}" was not found in the selected subscription (Happ stayed on "${resolvedDisplay}").`,
      );
    }
    if (!updated.connected) {
      await toast.hide();
      throw new Error(`Timed out waiting for ${resolvedDisplay} to connect.`);
    }

    toast.style = Toast.Style.Success;
    toast.title = `Connected: ${resolvedDisplay}`;
  }

  const cardActions = (
    <ActionPanel>
      {fastestItem && (
        <Action
          title={`Connect Fastest (${getEntryDisplayName(fastestItem.entry)})`}
          icon={Icon.Bolt}
          onAction={() => handleConnectItem(fastestItem)}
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
    <Widget.List isLoading={isLoading} layout={layout ?? Widget.List.Layout.Tiles} actions={cardActions}>
      {error ? (
        <Widget.EmptyState title="Couldn't load Happ servers" subtitle="Check Happ Desktop and reload" />
      ) : data && !data.status.installed ? (
        <Widget.EmptyState
          title="Happ Desktop not installed"
          subtitle="Install Happ Desktop or set its path in preferences"
        />
      ) : (
        <Widget.EmptyState title="No servers available" subtitle="Open Select Happ Country to discover servers" />
      )}

      {rankedItems.map((item) => {
        const displayName = getEntryDisplayName(item.entry);
        const isConnected = item.active && Boolean(status?.connected);
        const isFastest = fastestItem?.widgetId === item.widgetId;

        const accessories: Widget.Accessory[] = [];
        if (item.ping) {
          accessories.push({
            text: {
              value: formatPingValue(item.ping.latencyMs),
              color: getPingColor(item.ping.latencyMs),
            },
          });
        }

        const subtitle: Widget.Text | undefined = isConnected
          ? { value: "Connected", color: Color.Green }
          : item.active
            ? { value: "Selected", color: Color.Blue }
            : groups.length > 1 && item.group
              ? item.group.title
              : isFastest
                ? { value: "Fastest", color: Color.Green }
                : item.group?.title;

        const icon = isConnected
          ? { source: Icon.CheckCircle, tintColor: Color.Green }
          : isFastest
            ? { source: Icon.Bolt, tintColor: Color.Green }
            : { source: Icon.Globe, tintColor: Color.SecondaryText };

        return (
          <Widget.List.Item
            key={item.widgetId}
            id={item.widgetId}
            title={`${item.entry.flag} ${displayName}`}
            subtitle={subtitle}
            icon={icon}
            accessories={accessories}
            actions={
              <ActionPanel>
                <Action
                  title={isConnected ? "Disconnect VPN" : `Connect to ${displayName}`}
                  icon={isConnected ? Icon.Power : Icon.Wifi}
                  onAction={() => handleConnectItem(item)}
                />
                {fastestItem && fastestItem.widgetId !== item.widgetId && (
                  <Action
                    title={`Connect Fastest (${getEntryDisplayName(fastestItem.entry)})`}
                    icon={Icon.Bolt}
                    onAction={() => handleConnectItem(fastestItem)}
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
                  title="Reload"
                  icon={Icon.ArrowClockwise}
                  shortcut={Keyboard.Shortcut.Common.Refresh}
                  onAction={revalidate}
                />
              </ActionPanel>
            }
          />
        );
      })}
    </Widget.List>
  );
}
