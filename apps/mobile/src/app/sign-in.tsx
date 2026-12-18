import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSession } from "../implementation/session.tsx";
import { colors } from "../implementation/colors.ts";

export default function SignIn() {
  const { state, signIn, retry } = useSession();
  return (
    <SafeAreaView style={styles.screen}>
      <View style={styles.body}>
        <Text style={styles.title}>Executor</Text>
        <Text style={styles.subtitle}>Alerts and approvals from your Executor apps.</Text>
      </View>
      {state.kind === "loading" ? (
        <ActivityIndicator />
      ) : state.kind === "unavailable" || state.kind === "broken" ? (
        <View style={styles.actions}>
          <Text style={styles.error}>
            {state.kind === "unavailable"
              ? "Executor Cloud can't be reached right now."
              : "Executor couldn't read its saved sign-in on this phone."}
          </Text>
          <Pressable accessibilityRole="button" style={styles.button} onPress={retry}>
            <Text style={styles.buttonText}>Try again</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.actions}>
          {state.kind === "signed-out" && state.failed ? (
            <Text style={styles.error}>Sign-in didn't finish. Try again.</Text>
          ) : null}
          <Pressable accessibilityRole="button" style={styles.button} onPress={() => void signIn()}>
            <Text style={styles.buttonText}>Sign in to Executor Cloud</Text>
          </Pressable>
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 24, justifyContent: "space-between" },
  body: { flex: 1, justifyContent: "center", gap: 8 },
  title: { fontSize: 34, fontWeight: "700", color: colors.text },
  subtitle: { fontSize: 17, color: colors.secondaryText },
  actions: { gap: 12 },
  error: { color: colors.error, fontSize: 15 },
  button: {
    backgroundColor: colors.buttonBackground,
    borderRadius: 12,
    paddingVertical: 16,
    alignItems: "center",
  },
  buttonText: { color: colors.buttonText, fontSize: 17, fontWeight: "600" },
});
