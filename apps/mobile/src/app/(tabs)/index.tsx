import { useCallback } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { approvalPage, pendingApprovals } from "../../implementation/api.ts";
import { useSession, type Workspace } from "../../implementation/session.tsx";
import { useCloud } from "../../implementation/use-cloud.ts";
import { Placeholder } from "../../implementation/placeholder.tsx";
import { colors } from "../../implementation/colors.ts";

export default function Approvals() {
  const { state } = useSession();
  const read = useCallback((workspace: Workspace) => pendingApprovals(workspace.organization), []);
  const { loaded, refreshing, refresh } = useCloud(read);
  const slug = state.kind === "signed-in" ? state.workspace.slug : "";

  if (loaded.kind !== "ready")
    return <Placeholder loading={loaded.kind === "loading"} onRetry={() => void refresh()} />;
  return (
    <FlatList
      data={loaded.value}
      keyExtractor={(run) => run.id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      ListHeaderComponent={
        loaded.stale ? (
          <Text style={styles.stale}>Couldn't refresh. Pull to try again.</Text>
        ) : undefined
      }
      ListEmptyComponent={
        <Text style={styles.empty}>No scheduled runs are waiting for your approval.</Text>
      }
      renderItem={({ item: run }) => (
        <Pressable
          accessibilityRole="button"
          style={styles.row}
          onPress={() => void WebBrowser.openBrowserAsync(approvalPage(slug, run.id))}
        >
          <View style={styles.rowText}>
            <Text style={styles.name}>{run.name}</Text>
            <Text style={styles.detail}>
              {run.expiresAt === null
                ? "Waiting for approval"
                : `Expires ${run.expiresAt.toLocaleString()}`}
            </Text>
          </View>
          <Text style={styles.action}>Review</Text>
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
  },
  rowText: { flex: 1, gap: 4 },
  name: { fontSize: 17, fontWeight: "600", color: colors.text },
  detail: { fontSize: 14, color: colors.secondaryText },
  action: { fontSize: 17, color: colors.link },
  empty: { padding: 24, fontSize: 16, color: colors.secondaryText, textAlign: "center" },
  stale: { padding: 12, fontSize: 14, color: colors.warning, textAlign: "center" },
});
