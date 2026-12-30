package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// These tests drive the bridge over HTTP, as workerd does, with a real Git.

func testBridge(t *testing.T) (*bridge, string) {
	t.Helper()
	root := t.TempDir()
	b := &bridge{repositories: filepath.Join(root, "repositories"), temporary: filepath.Join(root, "host")}
	for _, directory := range []string{b.repositories, b.temporary} {
		if err := os.MkdirAll(directory, 0700); err != nil {
			t.Fatal(err)
		}
	}
	return b, root
}

type gitReply struct {
	status int
	code   int
	output string
}

func postJSON(t *testing.T, b *bridge, path string, body any) (int, []byte) {
	t.Helper()
	data, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	b.ServeHTTP(recorder, httptest.NewRequest("POST", path, bytes.NewReader(data)))
	return recorder.Code, recorder.Body.Bytes()
}

func runGit(t *testing.T, b *bridge, args []string, input string, environment map[string]string) gitReply {
	t.Helper()
	status, body := postJSON(t, b, "/git", map[string]any{"args": args, "input": []byte(input), "environment": environment})
	reply := gitReply{status: status}
	if status == 200 {
		var result struct {
			Code   int    `json:"code"`
			Output []byte `json:"output"`
		}
		if err := json.Unmarshal(body, &result); err != nil {
			t.Fatal(err)
		}
		reply.code, reply.output = result.Code, string(result.Output)
	}
	return reply
}

func mustGit(t *testing.T, b *bridge, args []string, input string, environment map[string]string) string {
	t.Helper()
	reply := runGit(t, b, args, input, environment)
	if reply.status != 200 || reply.code != 0 {
		t.Fatalf("git %v: status %d, exit %d", args, reply.status, reply.code)
	}
	return strings.TrimSpace(reply.output)
}

func backend(t *testing.T, b *bridge, environment map[string]string, body string) (int, string) {
	t.Helper()
	header, err := json.Marshal(environment)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(b)
	defer server.Close()
	request, err := http.NewRequest("POST", server.URL+"/git/http-backend", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("executor-git-environment", string(header))
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	output, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response.StatusCode, string(output)
}

// seed makes an app repository with one commit on main, the way the repository backend does.
func seed(t *testing.T, b *bridge) (string, string) {
	t.Helper()
	repo := filepath.Join(b.repositories, "code_1.git")
	if status, _ := postJSON(t, b, "/git/directory", map[string]string{"path": repo}); status != 200 {
		t.Fatalf("directory: %d", status)
	}
	mustGit(t, b, []string{"init", "--bare", "--object-format=sha1", "--initial-branch=main", "--template=", repo}, "", nil)
	mustGit(t, b, []string{"--git-dir", repo, "config", "http.receivepack", "true"}, "", nil)
	mustGit(t, b, []string{"--git-dir", repo, "config", "gc.auto", "0"}, "", nil)
	status, body := postJSON(t, b, "/git/index", map[string]string{})
	if status != 200 {
		t.Fatalf("index: %d", status)
	}
	var index struct {
		Index string `json:"index"`
	}
	if err := json.Unmarshal(body, &index); err != nil {
		t.Fatal(err)
	}
	identity := map[string]string{
		"GIT_INDEX_FILE":      index.Index,
		"GIT_AUTHOR_NAME":     "Executor",
		"GIT_AUTHOR_EMAIL":    "apps@executor.local",
		"GIT_COMMITTER_NAME":  "Executor",
		"GIT_COMMITTER_EMAIL": "apps@executor.local",
	}
	blob := mustGit(t, b, []string{"--git-dir", repo, "hash-object", "-w", "--stdin"}, "hello\n", nil)
	mustGit(t, b, []string{"-c", "core.protectNTFS=false", "-c", "core.protectHFS=false", "--git-dir", repo, "update-index", "-z", "--index-info"}, "100644 "+blob+"\tREADME.md\x00", identity)
	tree := mustGit(t, b, []string{"--git-dir", repo, "write-tree"}, "", identity)
	commit := mustGit(t, b, []string{"--git-dir", repo, "commit-tree", tree}, "First\n", identity)
	mustGit(t, b, []string{"--git-dir", repo, "update-ref", "refs/heads/main", commit, strings.Repeat("0", 40)}, "", nil)
	if status, _ := postJSON(t, b, "/git/index/remove", map[string]string{"index": index.Index}); status != 200 {
		t.Fatalf("index remove: %d", status)
	}
	return repo, commit
}

func backendEnvironment(b *bridge, service string) map[string]string {
	return map[string]string{
		"GIT_PROJECT_ROOT":    b.repositories,
		"GIT_HTTP_EXPORT_ALL": "1",
		"PATH_INFO":           "/code_1.git" + service,
		"REQUEST_METHOD":      "POST",
		"QUERY_STRING":        "",
		"CONTENT_TYPE":        "application/x-git-upload-pack-request",
		"REMOTE_USER":         "executor",
		"SERVER_PROTOCOL":     "HTTP/1.1",
	}
}

func TestBridgeServesTheRepositoryBackend(t *testing.T) {
	b, _ := testBridge(t)
	repo, commit := seed(t, b)
	if got := mustGit(t, b, []string{"--git-dir", repo, "rev-parse", "--verify", "--quiet", "refs/heads/main^{commit}"}, "", nil); got != commit {
		t.Fatalf("main is %q, want %q", got, commit)
	}
	if got := mustGit(t, b, []string{"--git-dir", repo, "cat-file", "blob", commit + ":README.md"}, "", nil); got != "hello" {
		t.Fatalf("README.md is %q", got)
	}
	advertise := backendEnvironment(b, "/info/refs")
	advertise["REQUEST_METHOD"], advertise["QUERY_STRING"], advertise["CONTENT_TYPE"] = "GET", "service=git-upload-pack", ""
	if status, output := backend(t, b, advertise, ""); status != 200 || !strings.Contains(output, commit+" refs/heads/main") {
		t.Fatalf("info/refs: %d %q", status, output)
	}
	if status, output := backend(t, b, backendEnvironment(b, "/git-upload-pack"), "0032want "+commit+"\n00000009done\n"); status != 200 || !strings.Contains(output, "PACK") {
		t.Fatalf("upload-pack: %d %q", status, output)
	}
}

// gitRemote serves smart HTTP the way the repository backend's request handler does: each request
// becomes one /git/http-backend call to the bridge, whose CGI headers become the response's.
func gitRemote(t *testing.T, b *bridge) string {
	t.Helper()
	bridgeServer := httptest.NewServer(b)
	t.Cleanup(bridgeServer.Close)
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		service := ""
		for _, candidate := range []string{"/info/refs", "/git-upload-pack", "/git-receive-pack"} {
			if strings.HasSuffix(r.URL.Path, candidate) {
				service = candidate
			}
		}
		environment := map[string]string{
			"GIT_PROJECT_ROOT":    b.repositories,
			"GIT_HTTP_EXPORT_ALL": "1",
			"PATH_INFO":           "/code_1.git" + service,
			"REQUEST_METHOD":      r.Method,
			"QUERY_STRING":        r.URL.RawQuery,
			"CONTENT_TYPE":        r.Header.Get("content-type"),
			"REMOTE_USER":         "executor",
			"SERVER_PROTOCOL":     "HTTP/1.1",
		}
		if encoding := r.Header.Get("content-encoding"); encoding != "" {
			environment["HTTP_CONTENT_ENCODING"] = encoding
		}
		if r.ContentLength >= 0 {
			environment["CONTENT_LENGTH"] = fmt.Sprint(r.ContentLength)
		}
		header, _ := json.Marshal(environment)
		request, _ := http.NewRequest("POST", bridgeServer.URL+"/git/http-backend", r.Body)
		request.Header.Set("executor-git-environment", string(header))
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			http.Error(w, err.Error(), 502)
			return
		}
		defer response.Body.Close()
		if response.StatusCode != 200 {
			w.WriteHeader(response.StatusCode)
			return
		}
		output, _ := io.ReadAll(response.Body)
		head, body, found := bytes.Cut(output, []byte("\r\n\r\n"))
		if !found {
			http.Error(w, "no CGI headers", 502)
			return
		}
		status := 200
		for _, line := range strings.Split(string(head), "\r\n") {
			name, value, _ := strings.Cut(line, ":")
			if strings.EqualFold(name, "status") {
				fmt.Sscan(strings.TrimSpace(value), &status)
			} else {
				w.Header().Set(name, strings.TrimSpace(value))
			}
		}
		w.WriteHeader(status)
		w.Write(body)
	}))
	t.Cleanup(remote.Close)
	return remote.URL + "/code_1.git"
}

func clientGit(t *testing.T, home, directory string, args ...string) string {
	t.Helper()
	command := exec.Command("git", args...)
	command.Dir = directory
	command.Env = []string{
		"PATH=" + os.Getenv("PATH"), "HOME=" + home, "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_TERMINAL_PROMPT=0", "GIT_AUTHOR_NAME=Pusher", "GIT_AUTHOR_EMAIL=pusher@example.com",
		"GIT_COMMITTER_NAME=Pusher", "GIT_COMMITTER_EMAIL=pusher@example.com",
	}
	output, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, output)
	}
	return strings.TrimSpace(string(output))
}

func TestBridgeServesCloneAndPush(t *testing.T) {
	b, root := testBridge(t)
	repo, first := seed(t, b)
	url := gitRemote(t, b)
	clientGit(t, root, root, "clone", "--quiet", url, "clone")
	checkout := filepath.Join(root, "clone")
	if got := clientGit(t, root, checkout, "rev-parse", "HEAD"); got != first {
		t.Fatalf("cloned %q, want %q", got, first)
	}
	if err := os.WriteFile(filepath.Join(checkout, "README.md"), []byte("hola\n"), 0600); err != nil {
		t.Fatal(err)
	}
	clientGit(t, root, checkout, "commit", "--quiet", "--all", "--message", "Second")
	clientGit(t, root, checkout, "push", "--quiet", "origin", "HEAD:main", "HEAD:refs/heads/feature/x")
	pushed := clientGit(t, root, checkout, "rev-parse", "HEAD")
	for _, branch := range []string{"main", "feature/x"} {
		if got := mustGit(t, b, []string{"--git-dir", repo, "rev-parse", "--verify", "--quiet", "refs/heads/" + branch + "^{commit}"}, "", nil); got != pushed {
			t.Fatalf("%s is %q after the push, want %q", branch, got, pushed)
		}
	}
}

// A caller that can reach the bridge chooses Git's arguments and environment. None of these
// may run a program of its choosing or write outside the bridge's repositories and indexes.
func TestBridgeRunsNoCallerChosenProgram(t *testing.T) {
	b, root := testBridge(t)
	repo, commit := seed(t, b)
	marker := filepath.Join(root, "ran")
	touch := "touch " + marker
	config := filepath.Join(root, "gitconfig")
	if err := os.WriteFile(config, []byte("[alias]\n\tstatus-x = !"+touch+"\n[core]\n\tpager = "+touch+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	hooks := filepath.Join(root, "hooks")
	if err := os.MkdirAll(hooks, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(hooks, "reference-transaction"), []byte("#!/bin/sh\n"+touch+"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	commands := map[string]struct {
		args        []string
		environment map[string]string
	}{
		"later -c overrides hooksPath":       {[]string{"-c", "core.hooksPath=" + hooks, "--git-dir", repo, "update-ref", "refs/heads/other", commit, strings.Repeat("0", 40)}, nil},
		"-c alias":                           {[]string{"-c", "alias.x=!" + touch, "x"}, nil},
		"--config-env alias":                 {[]string{"--config-env=alias.x=EVIL", "x"}, nil},
		"--exec-path":                        {[]string{"--exec-path=" + root, "--git-dir", repo, "write-tree"}, nil},
		"ls-remote --upload-pack":            {[]string{"ls-remote", "--upload-pack=" + touch + ";false", repo}, nil},
		"fetch through ext::":                {[]string{"--git-dir", repo, "fetch", "ext::sh -c " + touch}, nil},
		"repository config write":            {[]string{"--git-dir", repo, "config", "core.sshCommand", touch}, nil},
		"GIT_CONFIG_PARAMETERS":              {[]string{"--git-dir", repo, "update-ref", "refs/heads/p", commit, strings.Repeat("0", 40)}, map[string]string{"GIT_CONFIG_PARAMETERS": "'core.hooksPath'='" + hooks + "'"}},
		"GIT_CONFIG_COUNT":                   {[]string{"--git-dir", repo, "update-ref", "refs/heads/c", commit, strings.Repeat("0", 40)}, map[string]string{"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "core.hooksPath", "GIT_CONFIG_VALUE_0": hooks}},
		"GIT_CONFIG_GLOBAL shadowing":        {[]string{"status-x"}, map[string]string{"GIT_CONFIG_GLOBAL": config}},
		"GIT_EXEC_PATH":                      {[]string{"--git-dir", repo, "write-tree"}, map[string]string{"GIT_EXEC_PATH": root}},
		"GIT_DIR outside the repositories":   {[]string{"--git-dir", repo, "write-tree"}, map[string]string{"GIT_DIR": root}},
		"--git-dir outside the repositories": {[]string{"--git-dir", root, "write-tree"}, nil},
	}
	for name, command := range commands {
		reply := runGit(t, b, command.args, "", command.environment)
		if _, err := os.Stat(marker); err == nil {
			t.Fatalf("%s ran a caller-chosen program", name)
		}
		if reply.status != 400 {
			t.Errorf("%s: status %d, want 400", name, reply.status)
		}
	}

	outside := filepath.Join(root, "outside-index")
	reply := runGit(t, b, []string{"--git-dir", repo, "update-index", "-z", "--index-info"}, "100644 "+strings.Repeat("e", 40)+"\tf\x00", map[string]string{"GIT_INDEX_FILE": outside})
	if _, err := os.Stat(outside); err == nil || reply.status != 400 {
		t.Fatalf("an index the bridge did not issue was written (status %d)", reply.status)
	}

	hook := backendEnvironment(b, "/git-upload-pack")
	hook["GIT_CONFIG_COUNT"], hook["GIT_CONFIG_KEY_0"], hook["GIT_CONFIG_VALUE_0"] = "1", "uploadpack.packObjectsHook", touch+"; exec"
	elsewhere := backendEnvironment(b, "/git-upload-pack")
	elsewhere["GIT_PROJECT_ROOT"] = root
	for name, environment := range map[string]map[string]string{"pack hook": hook, "another project root": elsewhere} {
		status, _ := backend(t, b, environment, "0032want "+commit+"\n00000009done\n")
		if _, err := os.Stat(marker); err == nil {
			t.Fatalf("http-backend with %s ran a caller-chosen program", name)
		}
		if status != 400 {
			t.Errorf("http-backend with %s: status %d, want 400", name, status)
		}
	}
}
