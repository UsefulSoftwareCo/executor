import { Stack, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Effect } from "effect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { WebView } from "react-native-webview";
import { appPage, approveAppSignIn } from "../../implementation/api.ts";
import { navigation } from "../../implementation/app-page.ts";
import { Placeholder } from "../../implementation/placeholder.tsx";
import { useSession, type Workspace } from "../../implementation/session.tsx";
import { useCloud } from "../../implementation/use-cloud.ts";

export default function AppPageScreen() {
  const { app } = useLocalSearchParams<{ app: string }>();
  const read = useCallback((workspace: Workspace) => appPage(workspace.organization, app), [app]);
  const { loaded, refresh } = useCloud(read);
  if (loaded.kind !== "ready")
    return (
      <Placeholder
        loading={loaded.kind === "loading"}
        onRetry={() => void refresh()}
        message="This app has no page to open."
      />
    );
  return <AppWebView name={loaded.value.name} url={loaded.value.url} />;
}

type Problem = "sign-in" | "load";

const AppWebView = ({ name, url }: { readonly name: string; readonly url: string }) => {
  const { state, expired } = useSession();
  const home = useMemo(() => new URL(url), [url]);
  const [source, setSource] = useState({ uri: url });
  const [problem, setProblem] = useState<Problem | null>(null);
  const [attempt, setAttempt] = useState(0);
  const open = useRef(true);
  useEffect(
    () => () => {
      open.current = false;
    },
    [],
  );
  const organization = state.kind === "signed-in" ? state.workspace.organization : null;

  const follow = useCallback(
    (target: string) => {
      const next = navigation(target, home);
      switch (next.kind) {
        case "load":
          return true;
        case "blocked":
          return false;
        case "outside":
          void WebBrowser.openBrowserAsync(next.url);
          return false;
        case "sign-in-failed":
          setProblem("sign-in");
          return false;
        case "sign-in":
          if (organization === null) return false;
          void Effect.runPromise(
            approveAppSignIn(organization, next.request).pipe(
              Effect.map((location) => ({ kind: "approved", location }) as const),
              Effect.catchTag("SignedOut", () => Effect.succeed({ kind: "signed-out" } as const)),
              Effect.catchCause(() => Effect.succeed({ kind: "failed" } as const)),
            ),
          ).then((outcome) => {
            if (!open.current) return;
            if (outcome.kind === "approved")
              setSource({ uri: `${outcome.location}${next.fragment}` });
            else if (outcome.kind === "signed-out") expired();
            else setProblem("sign-in");
          });
          return false;
      }
    },
    [home, organization, expired],
  );

  const retry = useCallback(() => {
    setProblem(null);
    setSource({ uri: url });
    setAttempt((value) => value + 1);
  }, [url]);

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ title: name }} />
      {problem === null ? (
        <WebView
          key={attempt}
          source={source}
          incognito
          originWhitelist={["https://*", "http://*", "about:*"]}
          onShouldStartLoadWithRequest={(request) =>
            request.isTopFrame ? follow(request.url) : true
          }
          onOpenWindow={({ nativeEvent }) => {
            if (follow(nativeEvent.targetUrl)) setSource({ uri: nativeEvent.targetUrl });
          }}
          allowsBackForwardNavigationGestures
          pullToRefreshEnabled
          startInLoadingState
          renderLoading={() => <Placeholder loading onRetry={retry} />}
          onError={() => setProblem("load")}
        />
      ) : (
        <Placeholder
          loading={false}
          onRetry={retry}
          message={
            problem === "sign-in"
              ? "Executor couldn't sign you in to this app."
              : "This app's page didn't load."
          }
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  screen: { flex: 1 },
});
