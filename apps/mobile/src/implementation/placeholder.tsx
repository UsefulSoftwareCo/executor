import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { colors } from "./colors.ts";

export const Placeholder = ({
  loading,
  onRetry,
  message = "Couldn't load this from Executor Cloud.",
}: {
  readonly loading: boolean;
  readonly onRetry: () => void;
  readonly message?: string;
}) => (
  <View style={styles.center}>
    {loading ? (
      <ActivityIndicator />
    ) : (
      <>
        <Text style={styles.error}>{message}</Text>
        <Pressable accessibilityRole="button" onPress={onRetry}>
          <Text style={styles.action}>Try again</Text>
        </Pressable>
      </>
    )}
  </View>
);

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  error: { fontSize: 16, color: colors.error, textAlign: "center" },
  action: { fontSize: 17, color: colors.link },
});
