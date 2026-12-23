import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { colors } from "./colors.ts";
import { useSession } from "./session.tsx";

export const AccountList = () => {
  const { state, workspace, busy, error, signIn, select, signOut } = useSession();
  if (state.kind !== "ready") return null;
  return (
    <ScrollView contentContainerStyle={styles.list}>
      {state.accounts.identities.map((entry) => {
        const current = entry.id === workspace?.id;
        return (
          <View key={entry.id} style={styles.row}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: current, disabled: busy || current }}
              disabled={busy || current}
              onPress={() => select(entry.id)}
              style={styles.identity}
            >
              <Text style={styles.email}>{entry.email || entry.userId}</Text>
              <Text style={styles.team}>{entry.slug}</Text>
              <Text style={current ? styles.team : styles.action}>
                {current ? "Current account" : "Use this account"}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Sign out of ${entry.email || entry.userId} in ${entry.slug}`}
              disabled={busy}
              onPress={() => signOut(entry.id)}
              style={styles.signOut}
            >
              <Text style={styles.action}>Sign out</Text>
            </Pressable>
          </View>
        );
      })}
      {error && <Text style={styles.error}>{error}</Text>}
      <Pressable accessibilityRole="button" disabled={busy} onPress={signIn} style={styles.add}>
        {busy ? (
          <ActivityIndicator color={colors.buttonText} />
        ) : (
          <Text style={styles.addText}>
            {state.accounts.identities.length === 0 ? "Sign in to Executor Cloud" : "Add account"}
          </Text>
        )}
      </Pressable>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  list: { padding: 20, gap: 16 },
  row: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    paddingBottom: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.separator,
  },
  identity: { flex: 1, gap: 4 },
  email: { fontSize: 17, fontWeight: "600", color: colors.text },
  team: { fontSize: 15, color: colors.secondaryText },
  action: { fontSize: 16, color: colors.link },
  error: { fontSize: 15, color: colors.error },
  signOut: { paddingVertical: 12 },
  add: {
    backgroundColor: colors.buttonBackground,
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: "center",
  },
  addText: { color: colors.buttonText, fontSize: 17, fontWeight: "600" },
});
