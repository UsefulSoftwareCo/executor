import { useCallback } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text } from "react-native";
import { router } from "expo-router";
import { apps } from "../../implementation/api.ts";
import { type Workspace } from "../../implementation/session.tsx";
import { useCloud } from "../../implementation/use-cloud.ts";
import { Placeholder } from "../../implementation/placeholder.tsx";
import { colors } from "../../implementation/colors.ts";

export default function Apps() {
  const read = useCallback((workspace: Workspace) => apps(workspace.organization), []);
  const { loaded, refreshing, refresh } = useCloud(read);

  if (loaded.kind !== "ready")
    return <Placeholder loading={loaded.kind === "loading"} onRetry={() => void refresh()} />;
  return (
    <FlatList
      data={loaded.value}
      keyExtractor={({ app }) => app.id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      ListHeaderComponent={
        loaded.stale ? (
          <Text style={styles.stale}>Couldn't refresh. Pull to try again.</Text>
        ) : undefined
      }
      ListEmptyComponent={<Text style={styles.empty}>No apps in this organization yet.</Text>}
      renderItem={({ item: { app, url } }) => (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: url === null }}
          disabled={url === null}
          style={styles.row}
          onPress={() => {
            if (url !== null)
              router.push({
                pathname: "/open/[app]",
                params: { app: app.id, url, name: app.name },
              });
          }}
        >
          <Text style={styles.name}>{app.name}</Text>
          <Text style={url === null ? styles.none : styles.action}>
            {url === null ? "No UI" : "Open"}
          </Text>
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
  },
  name: { fontSize: 17, fontWeight: "600", flex: 1, color: colors.text },
  action: { fontSize: 17, color: colors.link },
  none: { fontSize: 15, color: colors.disabledText },
  empty: { padding: 24, fontSize: 16, color: colors.secondaryText, textAlign: "center" },
  stale: { padding: 12, fontSize: 14, color: colors.warning, textAlign: "center" },
});
